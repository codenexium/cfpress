import type { Hono } from "hono";
import type { AppEnv } from "../env";
import { setupSchema } from "../../shared/schemas";
import { constantTimeEqual, randomId } from "../lib/crypto";
import { AppError, ok } from "../lib/response";
import { getSetting, logActivity, now, run, setSetting } from "../db/client";
import {
  createSession,
  createUser,
  findUserByEmail,
  isSecureRequest,
  requestIp,
  setUserLastLogin,
  userAgent,
  writeSessionCookie,
} from "../services/auth";
import { isSetupComplete } from "../services/settings";

export function registerSetupRoutes(app: Hono<AppEnv>): void {
  app.get("/api/setup/status", async (c) => {
    const complete = await isSetupComplete(c.env);
    return ok(c, {
      setupComplete: complete,
      requiresSetupToken: !complete,
      hasSetupToken: Boolean(c.env.SETUP_TOKEN),
    });
  });

  app.post("/api/setup", async (c) => {
    if (await isSetupComplete(c.env)) {
      throw new AppError(409, "already_setup", "CFPress has already been set up");
    }
    if (!c.env.SETUP_TOKEN) {
      throw new AppError(
        503,
        "setup_token_missing",
        "SETUP_TOKEN is not configured. Add it as a Worker secret before running setup.",
      );
    }

    const body = setupSchema.parse(await c.req.json());
    if (!constantTimeEqual(body.setupToken, c.env.SETUP_TOKEN)) {
      throw new AppError(403, "invalid_setup_token", "The setup token is invalid");
    }

    const existing = await findUserByEmail(c.env, body.adminEmail);
    const user = existing ?? (await createUser(c.env, { email: body.adminEmail, name: body.adminName, role: "owner" }));
    // CFPress is single-owner: exactly one active account may reach /admin.
    // Disable any other rows (for example legacy admin accounts) instead of
    // leaving a second credential that could sign in later.
    await run(
      c.env.DB,
      "UPDATE users SET role = 'admin', status = 'disabled', updated_at = ? WHERE id <> ?",
      now(),
      user.id,
    );
    await run(
      c.env.DB,
      "UPDATE users SET role = 'owner', status = 'active', name = ?, updated_at = ? WHERE id = ?",
      body.adminName,
      now(),
      user.id,
    );

    const origin = new URL(c.req.url).origin;
    const finalUrl = body.siteUrl || origin;
    const host = new URL(finalUrl).host;
    const timestamp = now();

    await Promise.all([
      setSetting(c.env, "site_name", body.siteName),
      setSetting(c.env, "site_tagline", body.siteTagline),
      setSetting(c.env, "site_url", finalUrl.replace(/\/$/, "")),
      setSetting(c.env, "canonical_host", host),
      setSetting(c.env, "business_profile", {
        businessType: body.businessType,
        businessName: body.siteName,
        ownerName: body.adminName,
        tagline: body.siteTagline,
        country: body.country,
      }),
      setSetting(c.env, "security", { sessionDays: 30, canonicalHost: host }),
      setSetting(c.env, "setup_complete", true),
    ]);

    await run(
      c.env.DB,
      "INSERT OR IGNORE INTO redirects (id, from_path, to_path, status_code, created_at) VALUES (?, '/home', '/', 301, ?)",
      randomId("rds"),
      timestamp,
    );
    await setUserLastLogin(c.env, user.id);
    await logActivity(c.env, {
      actorId: user.id,
      actorEmail: user.email,
      action: "setup.complete",
      entityType: "site",
      entityId: host,
      ip: requestIp(c),
    });

    const days = 30;
    const { token, session } = await createSession(c.env, user, {
      userAgent: userAgent(c),
      ip: requestIp(c),
      days,
      elevatedAt: timestamp,
    });
    writeSessionCookie(c, token, { secure: isSecureRequest(c), days });

    return ok(c, {
      user: { id: user.id, email: user.email, name: body.adminName, role: "owner" },
      session,
      canonicalHost: host,
      siteUrl: finalUrl.replace(/\/$/, ""),
    }, 201);
  });

  app.get("/api/setup/check", async (c) => {
    const complete = await isSetupComplete(c.env);
    const siteName = await getSetting<string>(c.env, "site_name", "CFPress");
    return ok(c, { setupComplete: complete, siteName });
  });
}
