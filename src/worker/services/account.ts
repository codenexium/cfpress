import type { Context } from "hono";
import type { AppEnv, Env } from "../env";
import type { UserRow } from "../../shared/types";
import type { EmailConfig } from "../../shared/schemas";
import { constantTimeEqual, randomId, sha256Hex } from "../lib/crypto";
import { AppError } from "../lib/response";
import { first, logActivity, now, run } from "../db/client";
import { findUserById, requestIp, revokeOtherSessions, updateCurrentSessionEmail } from "./auth";
import { getEmailConfig } from "./settings";
import { sendEmailChangeCode, sendSecurityAlert } from "./email";
import { isDevAutoLogin } from "./dev-auth";
import { otpCode } from "./challenges";

export interface AccountView {
  email: string;
  emailVerifiedAt: number | null;
  recoveryEmail: string;
  recoveryEmailVerifiedAt: number | null;
  emailReady: boolean;
  devCodeFallback: boolean;
}

export interface EmailChangeRequestRow {
  id: string;
  user_id: string;
  email_type: "primary" | "recovery";
  action: "change" | "verify";
  previous_email: string;
  new_email: string;
  previous_code_hash: string | null;
  new_code_hash: string;
  attempts: number;
  expires_at: number;
  used_at: number | null;
  created_at: number;
}

const REQUEST_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;

export function emailDeliveryReady(env: Env, config: EmailConfig): boolean {
  if (config.provider === "none" || !config.fromEmail) return false;
  if (config.provider === "cloudflare" && !env.EMAIL) return false;
  return true;
}

export function accountViewFrom(
  env: Env,
  user: UserRow,
  config: EmailConfig,
  hostname: string,
): AccountView {
  const emailReady = emailDeliveryReady(env, config);
  return {
    email: user.email,
    emailVerifiedAt: user.email_verified_at,
    recoveryEmail: user.recovery_email,
    recoveryEmailVerifiedAt: user.recovery_email_verified_at,
    emailReady,
    devCodeFallback: !emailReady && isDevAutoLogin(env, hostname),
  };
}

export async function getAccountView(
  env: Env,
  userId: string,
  hostname: string,
): Promise<AccountView> {
  const [user, config] = await Promise.all([findUserById(env, userId), getEmailConfig(env)]);
  if (!user) throw new AppError(401, "unauthorized", "Authentication required");
  return accountViewFrom(env, user, config, hostname);
}

function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  if (!domain) return email;
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}${"*".repeat(Math.max(1, local.length - visible.length))}@${domain}`;
}

async function assertEmailAvailable(
  env: Env,
  userId: string,
  email: string,
  type: "primary" | "recovery",
  user: UserRow,
): Promise<void> {
  if (type === "primary" && user.recovery_email && email === user.recovery_email.toLowerCase()) {
    throw new AppError(
      400,
      "same_as_recovery",
      "The sign-in email cannot be the same as the recovery email",
    );
  }
  if (type === "recovery" && email === user.email.toLowerCase()) {
    throw new AppError(
      400,
      "same_as_primary",
      "The recovery email cannot be the same as the sign-in email",
    );
  }
  const conflict = await first<{ id: string }>(
    env.DB,
    `SELECT id FROM users
     WHERE id <> ? AND (lower(email) = ? OR lower(recovery_email) = ?)
     LIMIT 1`,
    userId,
    email,
    email,
  );
  if (conflict) {
    throw new AppError(409, "email_in_use", "That address is already used by another account");
  }
}

export interface EmailChangeRequestInput {
  type: "primary" | "recovery";
  action: "change" | "verify";
  email?: string | undefined;
}

export interface EmailChangeRequestResult {
  requestId: string;
  expiresAt: number;
  sent: Array<{ side: "previous" | "new"; address: string }>;
  devCodes?: { previous?: string; new: string };
}

export async function requestEmailChange(
  c: Context<AppEnv>,
  userId: string,
  input: EmailChangeRequestInput,
): Promise<EmailChangeRequestResult> {
  const env = c.env;
  const user = await findUserById(env, userId);
  if (!user) throw new AppError(401, "unauthorized", "Authentication required");
  const config = await getEmailConfig(env);
  const ready = emailDeliveryReady(env, config);
  const devFallback = !ready && isDevAutoLogin(env, new URL(c.req.url).hostname);

  let previousEmail: string;
  let newEmail: string;
  let previousTarget = "";
  let needsPreviousCode = false;

  if (input.action === "verify") {
    if (input.type === "primary") {
      previousEmail = user.email;
      newEmail = user.email;
    } else {
      if (!user.recovery_email) {
        throw new AppError(400, "recovery_not_set", "Add a recovery email before verifying it");
      }
      previousEmail = user.recovery_email;
      newEmail = user.recovery_email;
    }
  } else {
    const requested = input.email?.trim().toLowerCase() ?? "";
    if (!requested) throw new AppError(400, "email_required", "Enter the new email address");
    if (input.type === "primary") {
      if (requested === user.email.toLowerCase()) {
        throw new AppError(400, "email_unchanged", "That is already the sign-in email");
      }
      previousEmail = user.email;
      newEmail = requested;
      previousTarget = user.email;
      needsPreviousCode = true;
    } else {
      if (requested === user.recovery_email.toLowerCase()) {
        throw new AppError(400, "email_unchanged", "That is already the recovery email");
      }
      previousEmail = user.recovery_email;
      newEmail = requested;
      // With no recovery email yet, the primary address approves the addition.
      previousTarget = user.recovery_email || user.email;
      needsPreviousCode = true;
    }
    await assertEmailAvailable(env, userId, newEmail, input.type, user);
  }

  if (!ready && !devFallback) {
    throw new AppError(
      409,
      "email_unavailable",
      "Email delivery is not configured. Open Settings → Email and configure a provider before changing account emails.",
    );
  }

  let newCode = otpCode();
  let previousCode = "";
  if (needsPreviousCode) {
    previousCode = otpCode();
    while (previousCode === newCode) previousCode = otpCode();
  }

  const requestId = randomId("emc");
  const expiresAt = now() + REQUEST_TTL_MS;
  const [previousHash, newHash] = await Promise.all([
    previousCode ? sha256Hex(previousCode) : Promise.resolve(null),
    sha256Hex(newCode),
  ]);

  await run(
    env.DB,
    `UPDATE email_change_requests SET used_at = ?
     WHERE user_id = ? AND email_type = ? AND used_at IS NULL`,
    now(),
    userId,
    input.type,
  );
  await run(
    env.DB,
    `INSERT INTO email_change_requests
      (id, user_id, email_type, action, previous_email, new_email,
       previous_code_hash, new_code_hash, attempts, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    requestId,
    userId,
    input.type,
    input.action,
    previousEmail,
    newEmail,
    previousHash,
    newHash,
    expiresAt,
    now(),
  );

  // `sent` drives the UI, so it must reflect the intended recipients even
  // when local development replaces delivery with on-screen codes.
  const sent: EmailChangeRequestResult["sent"] = [];
  const hasPreviousTarget =
    Boolean(previousCode) &&
    Boolean(previousTarget) &&
    previousTarget.toLowerCase() !== newEmail.toLowerCase();
  if (hasPreviousTarget) sent.push({ side: "previous", address: maskEmail(previousTarget) });
  sent.push({ side: "new", address: maskEmail(newEmail) });

  if (devFallback) {
    console.info("Development email change codes", {
      requestId,
      type: input.type,
      action: input.action,
      previousTarget,
      newEmail,
      previousCode,
      newCode,
    });
  } else {
    const deliveries: Array<Promise<{ ok: boolean; error?: string }>> = [];
    if (hasPreviousTarget) {
      deliveries.push(
        sendEmailChangeCode(env, previousTarget, {
          emailType: input.type,
          side: "previous",
          previousEmail,
          newEmail,
          code: previousCode,
        }),
      );
    }
    deliveries.push(
      sendEmailChangeCode(env, newEmail, {
        emailType: input.type,
        side: "new",
        previousEmail,
        newEmail,
        code: newCode,
      }),
    );

    const results = await Promise.all(deliveries);
    const failure = results.find((result) => !result.ok);
    if (failure) {
      await run(
        env.DB,
        "UPDATE email_change_requests SET used_at = ? WHERE id = ?",
        now(),
        requestId,
      );
      throw new AppError(
        502,
        "email_failed",
        failure.error ?? "The verification email could not be sent. Check Settings → Email.",
      );
    }
  }

  return {
    requestId,
    expiresAt,
    sent,
    ...(devFallback
      ? { devCodes: { ...(previousCode ? { previous: previousCode } : {}), new: newCode } }
      : {}),
  };
}

export interface EmailChangeConfirmInput {
  requestId: string;
  code: string;
  previousCode?: string | undefined;
}

export async function confirmEmailChange(
  c: Context<AppEnv>,
  userId: string,
  input: EmailChangeConfirmInput,
): Promise<{ account: AccountView; revokedSessions: number }> {
  const env = c.env;
  const request = await first<EmailChangeRequestRow>(
    env.DB,
    `SELECT * FROM email_change_requests
     WHERE id = ? AND user_id = ? AND used_at IS NULL AND expires_at > ?
     LIMIT 1`,
    input.requestId,
    userId,
    now(),
  );
  if (!request) {
    throw new AppError(
      400,
      "invalid_request",
      "This verification request is invalid or has expired",
    );
  }
  if (request.attempts >= MAX_ATTEMPTS) {
    throw new AppError(429, "too_many_attempts", "Too many attempts. Start the change again.");
  }

  const [newHash, previousHash] = await Promise.all([
    sha256Hex(input.code),
    input.previousCode ? sha256Hex(input.previousCode) : Promise.resolve(""),
  ]);
  const newMatches = constantTimeEqual(request.new_code_hash, newHash);
  const previousMatches = request.previous_code_hash
    ? Boolean(input.previousCode) && constantTimeEqual(request.previous_code_hash, previousHash)
    : true;

  if (!newMatches || !previousMatches) {
    await run(
      env.DB,
      "UPDATE email_change_requests SET attempts = attempts + 1 WHERE id = ?",
      request.id,
    );
    throw new AppError(400, "invalid_code", "The verification code is invalid or has expired");
  }

  const consumed = await run(
    env.DB,
    "UPDATE email_change_requests SET used_at = ? WHERE id = ? AND used_at IS NULL",
    now(),
    request.id,
  );
  if ((consumed.meta.changes ?? 0) === 0) {
    throw new AppError(400, "invalid_request", "This verification request has already been used");
  }

  const user = await findUserById(env, userId);
  if (!user) throw new AppError(401, "unauthorized", "Authentication required");

  let revokedSessions = 0;

  if (request.action === "verify") {
    if (request.email_type === "primary") {
      if (user.email.toLowerCase() !== request.new_email.toLowerCase()) {
        throw new AppError(
          409,
          "email_changed",
          "The sign-in email changed while verifying. Start again.",
        );
      }
      await run(
        env.DB,
        "UPDATE users SET email_verified_at = ?, updated_at = ? WHERE id = ?",
        now(),
        now(),
        userId,
      );
    } else {
      if (user.recovery_email.toLowerCase() !== request.new_email.toLowerCase()) {
        throw new AppError(
          409,
          "email_changed",
          "The recovery email changed while verifying. Start again.",
        );
      }
      await run(
        env.DB,
        "UPDATE users SET recovery_email_verified_at = ?, updated_at = ? WHERE id = ?",
        now(),
        now(),
        userId,
      );
    }
    await logActivity(env, {
      actorId: userId,
      actorEmail: user.email,
      action: "account.email.verify",
      entityType: "user",
      entityId: userId,
      detail: { type: request.email_type, email: request.new_email },
      ip: requestIp(c),
    });
  } else if (request.email_type === "primary") {
    const currentPrimary = user.email.toLowerCase();
    const requestedNew = request.new_email.toLowerCase();
    if (currentPrimary !== request.previous_email.toLowerCase()) {
      throw new AppError(
        409,
        "email_changed",
        "The sign-in email changed while this request was pending. Start again.",
      );
    }
    if (currentPrimary === requestedNew) {
      throw new AppError(400, "email_unchanged", "That is already the sign-in email");
    }
    await assertEmailAvailable(env, userId, requestedNew, "primary", user);

    await run(
      env.DB,
      "UPDATE users SET email = ?, email_verified_at = ?, updated_at = ? WHERE id = ?",
      requestedNew,
      now(),
      now(),
      userId,
    );

    const sessionId = c.get("session")?.id ?? "";
    await updateCurrentSessionEmail(c, env, requestedNew);
    if (sessionId) revokedSessions = await revokeOtherSessions(env, userId, sessionId);

    await logActivity(env, {
      actorId: userId,
      actorEmail: requestedNew,
      action: "account.email.change",
      entityType: "user",
      entityId: userId,
      detail: { type: "primary", from: request.previous_email, to: requestedNew },
      ip: requestIp(c),
    });
    await Promise.allSettled([
      sendSecurityAlert(
        env,
        request.previous_email,
        "Your sign-in email changed",
        `The sign-in email for your account was changed to ${requestedNew}. If you did not make this change, reset your recovery codes and review active sessions immediately.`,
      ),
      sendSecurityAlert(
        env,
        requestedNew,
        "This email is now your sign-in address",
        "This address was confirmed as the sign-in email for your account. If you did not request this, contact the site owner immediately.",
      ),
    ]);
  } else {
    const currentRecovery = user.recovery_email.toLowerCase();
    const requestedNew = request.new_email.toLowerCase();
    if (currentRecovery !== request.previous_email.toLowerCase()) {
      throw new AppError(
        409,
        "email_changed",
        "The recovery email changed while this request was pending. Start again.",
      );
    }
    await assertEmailAvailable(env, userId, requestedNew, "recovery", user);

    await run(
      env.DB,
      "UPDATE users SET recovery_email = ?, recovery_email_verified_at = ?, updated_at = ? WHERE id = ?",
      requestedNew,
      now(),
      now(),
      userId,
    );

    await logActivity(env, {
      actorId: userId,
      actorEmail: user.email,
      action: "account.email.change",
      entityType: "user",
      entityId: userId,
      detail: {
        type: "recovery",
        from: request.previous_email,
        to: requestedNew,
      },
      ip: requestIp(c),
    });
    const alerts: Array<Promise<unknown>> = [
      sendSecurityAlert(
        env,
        user.email,
        "Recovery email updated",
        `The recovery email on your account was changed to ${requestedNew}. If you did not make this change, review your active sessions immediately.`,
      ),
      sendSecurityAlert(
        env,
        requestedNew,
        "This email is now your recovery address",
        "This address was confirmed as the recovery email for your account. If you did not request this, contact the site owner immediately.",
      ),
    ];
    if (request.previous_email && request.previous_email.toLowerCase() !== requestedNew) {
      alerts.push(
        sendSecurityAlert(
          env,
          request.previous_email,
          "Recovery email removed",
          `This address is no longer the recovery email for your account. It was replaced with ${requestedNew}.`,
        ),
      );
    }
    await Promise.allSettled(alerts);
  }

  await run(
    env.DB,
    `UPDATE email_change_requests SET used_at = ?
     WHERE user_id = ? AND email_type = ? AND used_at IS NULL AND id <> ?`,
    now(),
    userId,
    request.email_type,
    request.id,
  );

  return {
    account: await getAccountView(env, userId, new URL(c.req.url).hostname),
    revokedSessions,
  };
}

export async function cancelEmailChange(
  env: Env,
  userId: string,
  requestId: string,
): Promise<boolean> {
  const result = await run(
    env.DB,
    `UPDATE email_change_requests SET used_at = ?
     WHERE id = ? AND user_id = ? AND used_at IS NULL`,
    now(),
    requestId,
    userId,
  );
  return (result.meta.changes ?? 0) > 0;
}
