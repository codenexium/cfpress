import type { Hono } from "hono";
import type { AppEnv } from "../env";
import type { UserRow } from "../../shared/types";
import { z } from "zod";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { ok, AppError } from "../lib/response";
import { all, first, logActivity, now, run } from "../db/client";
import { base64ToBytes, bytesToBase64, constantTimeEqual, randomToken, sha256Hex } from "../lib/crypto";
import { rateLimit } from "../lib/rate-limit";
import {
  assertCsrf,
  clearSessionCookie,
  createSession,
  destroySession,
  elevateSession,
  findUserByEmail,
  isActiveOwner,
  isSecureRequest,
  isStepUpFresh,
  listSessions,
  requestIp,
  revokeSession,
  sessionDays,
  setUserLastLogin,
  STEP_UP_TTL_MS,
  userAgent,
  writeSessionCookie,
} from "../services/auth";
import {
  consumeChallenge,
  consumeRecoveryCode,
  createChallenge,
  findActiveChallengeByEmail,
  findChallengeById,
  findChallengeBySecret,
  incrementAttempts,
  otpCode,
  remainingRecoveryCodes,
} from "../services/challenges";
import { sendMagicLink, sendOtp, sendSecurityAlert } from "../services/email";
import { isSetupComplete, siteName, trustedOrigin } from "../services/settings";
import { isDevAutoLogin } from "../services/dev-auth";

const emailRequestSchema = z.object({ email: z.string().email().max(320) });
const otpVerifySchema = z.object({ email: z.string().email().max(320), code: z.string().regex(/^\d{6}$/) });
const recoverySchema = z.object({ email: z.string().email().max(320), code: z.string().min(8).max(64) });
const passkeyLoginOptionsSchema = z.object({ email: z.string().email().max(320).optional() });
const passkeyLoginVerifySchema = z.object({
  challengeId: z.string().min(1).max(80),
  response: z.record(z.string(), z.unknown()),
});
const passkeyRegisterVerifySchema = z.object({
  challengeId: z.string().min(1).max(80),
  response: z.record(z.string(), z.unknown()),
  name: z.string().max(80).default("Passkey"),
});
const stepUpOtpSchema = z.object({ code: z.string().regex(/^\d{6}$/) });

function origin(c: { req: { url: string }; env: AppEnv["Bindings"] }): Promise<{ origin: string; rpID: string }> {
  return trustedOrigin(c.env, c.req.url);
}

async function finishLogin(c: Parameters<typeof writeSessionCookie>[0], user: UserRow): Promise<Response> {
  if (!isActiveOwner(user)) {
    throw new AppError(403, "owner_only", "This account cannot sign in to the admin panel");
  }
  const days = await sessionDays(c.env);
  const { token, session } = await createSession(c.env, user, {
    userAgent: userAgent(c),
    ip: requestIp(c),
    days,
    elevatedAt: now(),
  });
  writeSessionCookie(c, token, { secure: isSecureRequest(c), days });
  await setUserLastLogin(c.env, user.id);
  await logActivity(c.env, {
    actorId: user.id,
    actorEmail: user.email,
    action: "auth.login",
    ip: requestIp(c),
  });
  return ok(c, {
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
    csrf: session.csrf,
  });
}

async function pluginNav(env: AppEnv["Bindings"]): Promise<Array<{ slug: string; label: string; icon: string; route: string }>> {
  const plugins = await all<{ slug: string; manifest_json: string }>(
    env.DB,
    "SELECT slug, manifest_json FROM plugins WHERE status = 'active' ORDER BY installed_at",
  );
  const nav: Array<{ slug: string; label: string; icon: string; route: string }> = [];
  for (const plugin of plugins) {
    try {
      const manifest = JSON.parse(plugin.manifest_json) as {
        sidebarMenu?: Array<{ label: string; icon?: string; route: string }>;
      };
      for (const item of manifest.sidebarMenu ?? []) {
        nav.push({ slug: plugin.slug, label: item.label, icon: item.icon ?? "puzzle", route: item.route });
      }
    } catch {
      // Ignore malformed plugin manifests at navigation time.
    }
  }
  return nav;
}

export function registerAuthRoutes(app: Hono<AppEnv>): void {
  app.get("/api/auth/session", async (c) => {
    const session = c.get("session");
    const setupComplete = await isSetupComplete(c.env);
    const name = await siteName(c.env);
    return ok(c, {
      authenticated: Boolean(session),
      user: session
        ? { id: session.userId, email: session.email, name: session.email, role: session.role }
        : null,
      csrf: session?.csrf ?? null,
      setupComplete,
      siteName: name,
      devAutoLogin: isDevAutoLogin(c.env, new URL(c.req.url).hostname),
      pluginNav: await pluginNav(c.env),
    });
  });

  app.get("/api/auth/providers", async (c) => {
    const passkeys = await first<{ count: number }>(c.env.DB, "SELECT COUNT(*) AS count FROM webauthn_credentials");
    const config = await first<{ value: string }>(
      c.env.DB,
      "SELECT value FROM settings WHERE key = 'email_config'",
    );
    let emailProvider = "none";
    try {
      emailProvider = (JSON.parse(config?.value ?? "{}") as { provider?: string }).provider ?? "none";
    } catch {
      emailProvider = "none";
    }
    return ok(c, {
      passkeys: (passkeys?.count ?? 0) > 0,
      email: emailProvider !== "none",
      emailProvider,
    });
  });

  app.post("/api/auth/magic/request", async (c) => {
    const { email } = emailRequestSchema.parse(await c.req.json());
    const limit = await rateLimit(c.env, `magic:${email.toLowerCase()}:${requestIp(c)}`, 5, 15 * 60);
    if (!limit.allowed) throw new AppError(429, "rate_limited", `Try again in ${limit.retryAfter} seconds`);
    const user = await findUserByEmail(c.env, email);
    if (user && isActiveOwner(user)) {
      await run(
        c.env.DB,
        "UPDATE auth_challenges SET used_at = ? WHERE email = ? AND kind = 'magic' AND used_at IS NULL",
        now(),
        user.email,
      );
      const secret = randomToken(32);
      await createChallenge(c.env, { kind: "magic", secret, userId: user.id, email: user.email });
      const link = `${(await origin(c)).origin}/api/auth/magic/verify?token=${encodeURIComponent(secret)}`;
      const delivery = await sendMagicLink(c.env, user.email, link);
      if (!delivery.ok) {
        console.error("Magic link delivery failed", { requestId: c.get("requestId"), error: delivery.error });
      }
    }
    return ok(c, { sent: true, message: "If that address belongs to an account, a sign-in link is on its way." });
  });

  app.get("/api/auth/magic/verify", async (c) => {
    const token = c.req.query("token") ?? "";
    if (!token) throw new AppError(400, "missing_token", "The sign-in link is incomplete");
    const challenge = await findChallengeBySecret(c.env, "magic", token);
    if (!challenge || !challenge.user_id) {
      throw new AppError(400, "invalid_token", "This sign-in link is invalid or has expired");
    }
    const user = await first<UserRow>(c.env.DB, "SELECT * FROM users WHERE id = ? AND status = 'active'", challenge.user_id);
    if (!user || !isActiveOwner(user)) throw new AppError(400, "invalid_token", "This account is unavailable");
    const consumed = await consumeChallenge(c.env, challenge.id);
    if (!consumed) throw new AppError(400, "invalid_token", "This sign-in link has already been used");

    const days = await sessionDays(c.env);
    const { token: sessionToken, session } = await createSession(c.env, user, {
      userAgent: userAgent(c),
      ip: requestIp(c),
      days,
      elevatedAt: now(),
    });
    void session;
    writeSessionCookie(c, sessionToken, { secure: isSecureRequest(c), days });
    await setUserLastLogin(c.env, user.id);
    await logActivity(c.env, { actorId: user.id, actorEmail: user.email, action: "auth.magic", ip: requestIp(c) });
    return c.redirect("/admin/", 302);
  });

  app.post("/api/auth/otp/request", async (c) => {
    const { email } = emailRequestSchema.parse(await c.req.json());
    const limit = await rateLimit(c.env, `otp:${email.toLowerCase()}:${requestIp(c)}`, 5, 15 * 60);
    if (!limit.allowed) throw new AppError(429, "rate_limited", `Try again in ${limit.retryAfter} seconds`);
    const user = await findUserByEmail(c.env, email);
    if (user && isActiveOwner(user)) {
      await run(
        c.env.DB,
        "UPDATE auth_challenges SET used_at = ? WHERE email = ? AND kind = 'otp' AND used_at IS NULL",
        now(),
        user.email,
      );
      const code = otpCode();
      await createChallenge(c.env, { kind: "otp", secret: code, userId: user.id, email: user.email });
      const delivery = await sendOtp(c.env, user.email, code);
      if (!delivery.ok) {
        console.error("OTP delivery failed", { requestId: c.get("requestId"), error: delivery.error });
      }
    }
    return ok(c, { sent: true, message: "If that address belongs to an account, a code is on its way." });
  });

  app.post("/api/auth/otp/verify", async (c) => {
    const body = otpVerifySchema.parse(await c.req.json());
    const limit = await rateLimit(c.env, `otp-verify:${body.email.toLowerCase()}`, 10, 10 * 60);
    if (!limit.allowed) throw new AppError(429, "rate_limited", "Too many attempts. Request a new code.");
    const challenge = await findActiveChallengeByEmail(c.env, "otp", body.email);
    if (!challenge || !challenge.user_id || challenge.attempts >= 5) {
      if (challenge) await consumeChallenge(c.env, challenge.id);
      throw new AppError(400, "invalid_code", "The code is invalid or has expired");
    }
    const suppliedHash = await sha256Hex(body.code);
    if (!constantTimeEqual(suppliedHash, challenge.token_hash ?? "")) {
      await incrementAttempts(c.env, challenge.id);
      if (challenge.attempts + 1 >= 5) await consumeChallenge(c.env, challenge.id);
      throw new AppError(400, "invalid_code", "The code is invalid or has expired");
    }
    const user = await first<UserRow>(c.env.DB, "SELECT * FROM users WHERE id = ? AND status = 'active'", challenge.user_id);
    if (!user || !isActiveOwner(user)) throw new AppError(400, "invalid_code", "The account is unavailable");
    if (!(await consumeChallenge(c.env, challenge.id))) {
      throw new AppError(400, "invalid_code", "The code has already been used");
    }
    return finishLogin(c, user);
  });

  app.post("/api/auth/recovery/verify", async (c) => {
    const body = recoverySchema.parse(await c.req.json());
    const limit = await rateLimit(c.env, `recovery:${body.email.toLowerCase()}`, 5, 30 * 60);
    if (!limit.allowed) throw new AppError(429, "rate_limited", "Too many recovery attempts");
    const user = await findUserByEmail(c.env, body.email);
    if (!user || !isActiveOwner(user) || !(await consumeRecoveryCode(c.env, user.id, body.code))) {
      throw new AppError(400, "invalid_code", "The recovery code is invalid or has already been used");
    }
    await sendSecurityAlert(c.env, user.email, "A recovery code was used", `A recovery code was used to sign in from ${requestIp(c)}. If this was not you, review your active sessions immediately.`);
    return finishLogin(c, user);
  });

  app.post("/api/auth/passkey/register/options", async (c) => {
    const user = c.get("user");
    if (!user || c.get("authMethod") !== "session") {
      throw new AppError(401, "unauthorized", "Sign in before registering a passkey");
    }
    assertCsrf(c);
    const { origin: expectedOrigin, rpID } = await origin(c);
    void expectedOrigin;
    const credentials = await all<{ credential_id: string; transports: string }>(
      c.env.DB,
      "SELECT credential_id, transports FROM webauthn_credentials WHERE user_id = ?",
      user.id,
    );
    const options = await generateRegistrationOptions({
      rpName: await siteName(c.env),
      rpID,
      userName: user.email,
      userDisplayName: user.name,
      userID: new TextEncoder().encode(user.id) as Uint8Array<ArrayBuffer>,
      attestationType: "none",
      excludeCredentials: credentials.map((credential) => ({
        id: credential.credential_id,
        transports: JSON.parse(credential.transports) as never[],
      })),
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    });
    const challenge = await createChallenge(c.env, {
      kind: "passkey-register",
      secret: options.challenge,
      userId: user.id,
      email: user.email,
    });
    return ok(c, { challengeId: challenge.id, options });
  });

  app.post("/api/auth/passkey/register/verify", async (c) => {
    const user = c.get("user");
    if (!user || c.get("authMethod") !== "session") {
      throw new AppError(401, "unauthorized", "Sign in before registering a passkey");
    }
    assertCsrf(c);
    const body = passkeyRegisterVerifySchema.parse(await c.req.json());
    const challenge = await findChallengeById(c.env, body.challengeId, "passkey-register");
    if (!challenge || challenge.user_id !== user.id || !challenge.challenge) {
      throw new AppError(400, "invalid_challenge", "The passkey challenge is invalid or expired");
    }
    const { origin: expectedOrigin, rpID } = await origin(c);
    const verification = await verifyRegistrationResponse({
      response: body.response as never,
      expectedChallenge: challenge.challenge,
      expectedOrigin,
      expectedRPID: rpID,
      requireUserVerification: true,
    });
    if (!verification.verified || !verification.registrationInfo) {
      throw new AppError(400, "passkey_failed", "The passkey could not be verified");
    }
    await consumeChallenge(c.env, challenge.id);
    const info = verification.registrationInfo.credential;
    await run(
      c.env.DB,
      `INSERT INTO webauthn_credentials
        (id, user_id, credential_id, public_key, counter, transports, device_type, backed_up, name, registered_ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      crypto.randomUUID(),
      user.id,
      info.id,
      bytesToBase64(info.publicKey),
      info.counter,
      JSON.stringify(info.transports ?? []),
      verification.registrationInfo.credentialDeviceType,
      verification.registrationInfo.credentialBackedUp ? 1 : 0,
      body.name.trim() || "Passkey",
      requestIp(c),
      now(),
    );
    await logActivity(c.env, { actorId: user.id, actorEmail: user.email, action: "auth.passkey.add", ip: requestIp(c) });
    return ok(c, { registered: true });
  });

  app.delete("/api/auth/passkey/:id", async (c) => {
    const user = c.get("user");
    if (!user || c.get("authMethod") !== "session") {
      throw new AppError(403, "session_required", "Sign in to manage passkeys");
    }
    assertCsrf(c);
    const id = c.req.param("id");
    const passkey = await first<{ name: string }>(
      c.env.DB,
      "SELECT name FROM webauthn_credentials WHERE id = ? AND user_id = ?",
      id,
      user.id,
    );
    if (!passkey) throw new AppError(404, "not_found", "Passkey not found");
    const deleted = await run(
      c.env.DB,
      "DELETE FROM webauthn_credentials WHERE id = ? AND user_id = ?",
      id,
      user.id,
    );
    if (!deleted.meta.changes) throw new AppError(404, "not_found", "Passkey not found");
    const remainingRow = await first<{ count: number }>(
      c.env.DB,
      "SELECT COUNT(*) AS count FROM webauthn_credentials WHERE user_id = ?",
      user.id,
    );
    const remaining = remainingRow?.count ?? 0;
    await logActivity(c.env, {
      actorId: user.id,
      actorEmail: user.email,
      action: "auth.passkey.revoke",
      entityType: "passkey",
      entityId: id,
      detail: { name: passkey.name, remaining },
      ip: requestIp(c),
    });
    await Promise.allSettled([
      sendSecurityAlert(
        c.env,
        user.email,
        "A passkey was removed",
        `The passkey "${passkey.name}" was removed from your account from ${requestIp(c)}. If this was not you, review your active sessions and recovery codes immediately.`,
      ),
    ]);
    return ok(c, { revoked: true, remaining });
  });

  app.post("/api/auth/passkey/login/options", async (c) => {
    const body = passkeyLoginOptionsSchema.parse(await c.req.json().catch(() => ({})));
    const { rpID } = await origin(c);
    const user = body.email ? await findUserByEmail(c.env, body.email) : null;
    const credentials = user
      ? await all<{ credential_id: string; transports: string }>(
          c.env.DB,
          "SELECT credential_id, transports FROM webauthn_credentials WHERE user_id = ?",
          user.id,
        )
      : [];
    const options = await generateAuthenticationOptions({
      rpID,
      allowCredentials: credentials.map((credential) => ({
        id: credential.credential_id,
        transports: JSON.parse(credential.transports) as never[],
      })),
      userVerification: "required",
    });
    const challenge = await createChallenge(c.env, {
      kind: "passkey-login",
      secret: options.challenge,
      userId: user?.id ?? null,
      email: user?.email ?? null,
    });
    return ok(c, { challengeId: challenge.id, options });
  });

  app.post("/api/auth/passkey/login/verify", async (c) => {
    const body = passkeyLoginVerifySchema.parse(await c.req.json());
    const challenge = await findChallengeById(c.env, body.challengeId, "passkey-login");
    if (!challenge?.challenge) throw new AppError(400, "invalid_challenge", "The passkey challenge is invalid or expired");
    const response = body.response as never as { id: string };
    const credential = await first<{
      id: string;
      user_id: string;
      credential_id: string;
      public_key: string;
      counter: number;
      transports: string;
    }>(c.env.DB, "SELECT * FROM webauthn_credentials WHERE credential_id = ?", response.id);
    if (!credential) throw new AppError(400, "passkey_failed", "This passkey is not registered");
    if (challenge.user_id && challenge.user_id !== credential.user_id) {
      throw new AppError(400, "passkey_failed", "This passkey does not belong to the requested account");
    }
    const user = await first<UserRow>(c.env.DB, "SELECT * FROM users WHERE id = ? AND status = 'active'", credential.user_id);
    if (!user || !isActiveOwner(user)) throw new AppError(400, "passkey_failed", "The account is unavailable");
    const { origin: expectedOrigin, rpID } = await origin(c);
    const verification = await verifyAuthenticationResponse({
      response: response as never,
      expectedChallenge: challenge.challenge,
      expectedOrigin,
      expectedRPID: rpID,
      credential: {
        id: credential.credential_id,
        publicKey: base64ToBytes(credential.public_key) as Uint8Array<ArrayBuffer>,
        counter: credential.counter,
        transports: JSON.parse(credential.transports) as never[],
      },
      requireUserVerification: true,
    });
    if (!verification.verified) throw new AppError(400, "passkey_failed", "The passkey assertion was not verified");
    await consumeChallenge(c.env, challenge.id);
    await run(
      c.env.DB,
      "UPDATE webauthn_credentials SET counter = ?, last_used_at = ? WHERE id = ?",
      verification.authenticationInfo.newCounter,
      now(),
      credential.id,
    );
    return finishLogin(c, user);
  });

  // Step-up re-authentication for sensitive owner actions. Passkeys are the
  // primary factor; email OTP is the fallback when passkeys are unavailable.
  app.get("/api/auth/step-up/status", async (c) => {
    const session = c.get("session");
    if (!session) throw new AppError(401, "unauthorized", "Authentication required");
    const passkeys = await first<{ count: number }>(
      c.env.DB,
      "SELECT COUNT(*) AS count FROM webauthn_credentials WHERE user_id = ?",
      session.userId,
    );
    const config = await first<{ value: string }>(
      c.env.DB,
      "SELECT value FROM settings WHERE key = 'email_config'",
    );
    let emailProvider = "none";
    try {
      emailProvider = (JSON.parse(config?.value ?? "{}") as { provider?: string }).provider ?? "none";
    } catch {
      emailProvider = "none";
    }
    return ok(c, {
      elevated: isStepUpFresh(session),
      elevatedUntil: session.elevatedAt ? session.elevatedAt + STEP_UP_TTL_MS : null,
      passkeys: (passkeys?.count ?? 0) > 0,
      emailAvailable: emailProvider !== "none",
      emailProvider,
      email: session.email,
      stepUpTtlSeconds: Math.floor(STEP_UP_TTL_MS / 1000),
    });
  });

  app.post("/api/auth/step-up/passkey/options", async (c) => {
    const session = c.get("session");
    const user = c.get("user");
    if (!session || !user || c.get("authMethod") !== "session") {
      throw new AppError(401, "unauthorized", "Authentication required");
    }
    assertCsrf(c);
    const credentials = await all<{ credential_id: string; transports: string }>(
      c.env.DB,
      "SELECT credential_id, transports FROM webauthn_credentials WHERE user_id = ?",
      user.id,
    );
    if (!credentials.length) throw new AppError(400, "no_passkey", "Register a passkey first");
    const { rpID } = await origin(c);
    const options = await generateAuthenticationOptions({
      rpID,
      allowCredentials: credentials.map((credential) => ({
        id: credential.credential_id,
        transports: JSON.parse(credential.transports) as never[],
      })),
      userVerification: "required",
    });
    const challenge = await createChallenge(c.env, {
      kind: "passkey-login",
      secret: options.challenge,
      userId: user.id,
      email: user.email,
      payload: { stepUp: true },
    });
    return ok(c, { challengeId: challenge.id, options });
  });

  app.post("/api/auth/step-up/passkey/verify", async (c) => {
    const session = c.get("session");
    if (!session || c.get("authMethod") !== "session") {
      throw new AppError(401, "unauthorized", "Authentication required");
    }
    assertCsrf(c);
    const body = passkeyLoginVerifySchema.parse(await c.req.json());
    const challenge = await findChallengeById(c.env, body.challengeId, "passkey-login");
    if (!challenge?.challenge || challenge.user_id !== session.userId) {
      throw new AppError(400, "invalid_challenge", "The step-up challenge is invalid or expired");
    }
    let isStepUp = false;
    try {
      isStepUp = (JSON.parse(challenge.payload) as { stepUp?: boolean }).stepUp === true;
    } catch {
      isStepUp = false;
    }
    if (!isStepUp) throw new AppError(400, "invalid_challenge", "The step-up challenge is invalid");
    const response = body.response as never as { id: string };
    const credential = await first<{
      id: string;
      user_id: string;
      credential_id: string;
      public_key: string;
      counter: number;
      transports: string;
    }>(c.env.DB, "SELECT * FROM webauthn_credentials WHERE credential_id = ?", response.id);
    if (!credential || credential.user_id !== session.userId) {
      throw new AppError(400, "passkey_failed", "This passkey is not registered to this account");
    }
    const { origin: expectedOrigin, rpID } = await origin(c);
    const verification = await verifyAuthenticationResponse({
      response: response as never,
      expectedChallenge: challenge.challenge,
      expectedOrigin,
      expectedRPID: rpID,
      credential: {
        id: credential.credential_id,
        publicKey: base64ToBytes(credential.public_key) as Uint8Array<ArrayBuffer>,
        counter: credential.counter,
        transports: JSON.parse(credential.transports) as never[],
      },
      requireUserVerification: true,
    });
    if (!verification.verified) throw new AppError(400, "passkey_failed", "The passkey assertion was not verified");
    await consumeChallenge(c.env, challenge.id);
    await run(
      c.env.DB,
      "UPDATE webauthn_credentials SET counter = ?, last_used_at = ? WHERE id = ?",
      verification.authenticationInfo.newCounter,
      now(),
      credential.id,
    );
    await elevateSession(c, c.env);
    await logActivity(c.env, {
      actorId: session.userId,
      actorEmail: session.email,
      action: "auth.step_up.passkey",
      ip: requestIp(c),
    });
    return ok(c, { elevated: true });
  });

  app.post("/api/auth/step-up/otp/request", async (c) => {
    const session = c.get("session");
    if (!session || c.get("authMethod") !== "session") {
      throw new AppError(401, "unauthorized", "Authentication required");
    }
    assertCsrf(c);
    const limit = await rateLimit(
      c.env,
      `step-up-otp:${session.userId}:${requestIp(c)}`,
      5,
      15 * 60,
    );
    if (!limit.allowed) throw new AppError(429, "rate_limited", `Try again in ${limit.retryAfter} seconds`);
    await run(
      c.env.DB,
      "UPDATE auth_challenges SET used_at = ? WHERE user_id = ? AND kind = 'otp' AND used_at IS NULL",
      now(),
      session.userId,
    );
    const code = otpCode();
    await createChallenge(c.env, {
      kind: "otp",
      secret: code,
      userId: session.userId,
      email: session.email,
      payload: { stepUp: true },
    });
    const delivery = await sendOtp(c.env, session.email, code);
    if (!delivery.ok) throw new AppError(502, "email_failed", delivery.error ?? "Could not send the code");
    return ok(c, { sent: true, email: session.email });
  });

  app.post("/api/auth/step-up/otp/verify", async (c) => {
    const session = c.get("session");
    if (!session || c.get("authMethod") !== "session") {
      throw new AppError(401, "unauthorized", "Authentication required");
    }
    assertCsrf(c);
    const body = stepUpOtpSchema.parse(await c.req.json());
    const limit = await rateLimit(c.env, `step-up-otp-verify:${session.userId}`, 10, 10 * 60);
    if (!limit.allowed) throw new AppError(429, "rate_limited", "Too many attempts. Request a new code.");
    const challenge = await findActiveChallengeByEmail(c.env, "otp", session.email);
    if (!challenge || challenge.user_id !== session.userId || challenge.attempts >= 5) {
      if (challenge) await consumeChallenge(c.env, challenge.id);
      throw new AppError(400, "invalid_code", "The code is invalid or has expired");
    }
    const suppliedHash = await sha256Hex(body.code);
    if (!constantTimeEqual(suppliedHash, challenge.token_hash ?? "")) {
      await incrementAttempts(c.env, challenge.id);
      if (challenge.attempts + 1 >= 5) await consumeChallenge(c.env, challenge.id);
      throw new AppError(400, "invalid_code", "The code is invalid or has expired");
    }
    if (!(await consumeChallenge(c.env, challenge.id))) {
      throw new AppError(400, "invalid_code", "The code has already been used");
    }
    await elevateSession(c, c.env);
    await logActivity(c.env, {
      actorId: session.userId,
      actorEmail: session.email,
      action: "auth.step_up.otp",
      ip: requestIp(c),
    });
    return ok(c, { elevated: true });
  });

  app.post("/api/auth/logout", async (c) => {
    if (c.get("session")) {
      assertCsrf(c);
      await logActivity(c.env, {
        actorId: c.get("user")?.id ?? null,
        actorEmail: c.get("user")?.email ?? "unknown",
        action: "auth.logout",
        ip: requestIp(c),
      });
    }
    await destroySession(c, c.env);
    clearSessionCookie(c, isSecureRequest(c));
    return ok(c, { loggedOut: true });
  });

  app.get("/api/auth/sessions", async (c) => {
    const session = c.get("session");
    if (!session) throw new AppError(401, "unauthorized", "Authentication required");
    const sessions = await listSessions(c.env, session.userId);
    return ok(c, {
      current: session.id,
      sessions: sessions.map((item) => ({
        id: item.id,
        createdAt: item.createdAt,
        expiresAt: item.expiresAt,
        userAgent: item.userAgent,
        ip: item.ip,
        current: item.id === session.id,
      })),
    });
  });

  app.delete("/api/auth/sessions/:id", async (c) => {
    const session = c.get("session");
    if (!session) throw new AppError(401, "unauthorized", "Authentication required");
    assertCsrf(c);
    const id = c.req.param("id");
    if (id === session.id) throw new AppError(400, "current_session", "Use sign out to end the current session");
    const revoked = await revokeSession(c.env, session.userId, id);
    if (!revoked) throw new AppError(404, "not_found", "Session not found");
    return ok(c, { revoked: true });
  });

  app.get("/api/auth/recovery/status", async (c) => {
    const session = c.get("session");
    if (!session) throw new AppError(401, "unauthorized", "Authentication required");
    return ok(c, { remaining: await remainingRecoveryCodes(c.env, session.userId) });
  });
}
