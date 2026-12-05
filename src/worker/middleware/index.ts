import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../env";
import type { AuthUser } from "../../shared/types";
import { randomId } from "../lib/crypto";
import { AppError } from "../lib/response";
import { ensureMigrations } from "../db/migrations";
import {
  assertCsrf,
  createSession,
  isSecureRequest,
  readSession,
  requestIp,
  userAgent,
  verifyApiKey,
  writeSessionCookie,
} from "../services/auth";
import { isDevAutoLogin, resolveDevUser } from "../services/dev-auth";

export const requestContext = createMiddleware<AppEnv>(async (c, next) => {
  c.set("requestId", c.req.header("cf-ray") ?? randomId("req"));
  c.set("session", null);
  c.set("user", null);
  c.set("authMethod", "public");
  c.set("apiKeyScopes", []);
  await next();
});

export const securityHeaders = createMiddleware<AppEnv>(async (c, next) => {
  const path = new URL(c.req.url).pathname;
  const isAdmin = path === "/admin" || path.startsWith("/admin/");
  const isApi = path.startsWith("/api/");
  const isPreview = path.startsWith("/api/preview/");
  const scriptPolicy = isAdmin ? "'self'" : "'self' 'unsafe-inline'";

  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", isAdmin ? "no-referrer" : "strict-origin-when-cross-origin");
  c.header("X-Frame-Options", isPreview ? "SAMEORIGIN" : "DENY");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  c.header("Cross-Origin-Opener-Policy", "same-origin");
  c.header(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      `script-src ${scriptPolicy}`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data: https://fonts.gstatic.com",
      "connect-src 'self' https:",
      "frame-src 'self' https:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      `frame-ancestors ${isPreview ? "'self'" : "'none'"}`,
    ].join("; "),
  );
  if (new URL(c.req.url).protocol === "https:") {
    c.header("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  }
  if (isApi) c.header("Cache-Control", "no-store");

  await next();
});

export const database = createMiddleware<AppEnv>(async (c, next) => {
  await ensureMigrations(c.env.DB);
  await next();
});

export const sessionLoader = createMiddleware<AppEnv>(async (c, next) => {
  const session = await readSession(c, c.env);
  if (session) {
    c.set("session", session);
    const user: AuthUser = {
      id: session.userId,
      email: session.email,
      name: session.email,
      role: session.role,
    };
    c.set("user", user);
    c.set("authMethod", "session");
  } else if (isDevAutoLogin(c.env, new URL(c.req.url).hostname)) {
    const user = await resolveDevUser(c.env, c);
    const days = 30;
    const { token, session: devSession } = await createSession(c.env, user, {
      userAgent: userAgent(c),
      ip: requestIp(c),
      days,
    });
    writeSessionCookie(c, token, { secure: isSecureRequest(c), days });
    c.set("session", devSession);
    c.set("user", {
      id: user.id,
      email: user.email,
      name: user.name || user.email,
      role: user.role,
    });
    c.set("authMethod", "session");
  }
  await next();
});

export const adminGuard = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get("user")) {
    assertCsrf(c);
    await next();
    return;
  }

  const authorization = c.req.header("authorization") ?? "";
  if (authorization.startsWith("Bearer ")) {
    const rawKey = authorization.slice(7).trim();
    const verified = await verifyApiKey(c.env, rawKey);
    if (!verified) throw new AppError(401, "invalid_api_key", "Invalid or revoked API key");
    c.set("user", verified.user);
    c.set("authMethod", "api-key");
    c.set("apiKeyScopes", verified.scopes);
    await next();
    return;
  }

  throw new AppError(401, "unauthorized", "Authentication required");
});

export function clientIp(c: Parameters<typeof requestIp>[0]): string {
  return requestIp(c);
}
