import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppEnv, Env } from "../env";
import type { AuthUser, SessionData, UserRow } from "../../shared/types";
import { SESSION_COOKIE, SESSION_PREFIX } from "../../shared/constants";
import { constantTimeEqual, randomId, randomToken, sha256Hex } from "../lib/crypto";
import { all, first, getSetting, now, run } from "../db/client";
import { AppError } from "../lib/response";

export interface SessionCookieOptions {
  secure: boolean;
  days: number;
}

function sessionKey(token: string): Promise<string> {
  return sha256Hex(token).then((hash) => `${SESSION_PREFIX}${hash}`);
}

export function requestIp(c: Context<AppEnv>): string {
  return (
    c.req.header("cf-connecting-ip") ??
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
    ""
  );
}

export function userAgent(c: Context<AppEnv>): string {
  return c.req.header("user-agent")?.slice(0, 500) ?? "";
}

export async function toAuthUser(row: UserRow): Promise<AuthUser> {
  return { id: row.id, email: row.email, name: row.name, role: row.role };
}

/**
 * CFPress is a single-owner CMS. Only the active owner account may hold an
 * admin session or use an admin API key. Plugin customers/members must never
 * be stored in the core `users` table.
 */
export function isActiveOwner(user: UserRow | null | undefined): user is UserRow {
  return Boolean(user && user.role === "owner" && user.status === "active");
}

export async function findUserByEmail(env: Env, email: string): Promise<UserRow | null> {
  return first<UserRow>(env.DB, "SELECT * FROM users WHERE lower(email) = lower(?)", email);
}

export async function findUserById(env: Env, id: string): Promise<UserRow | null> {
  return first<UserRow>(env.DB, "SELECT * FROM users WHERE id = ?", id);
}

export async function listUsers(env: Env): Promise<UserRow[]> {
  return all<UserRow>(env.DB, "SELECT * FROM users ORDER BY created_at ASC");
}

export async function createUser(
  env: Env,
  input: { email: string; name: string; role?: "owner" | "admin" },
): Promise<UserRow> {
  const id = randomId("usr");
  const timestamp = now();
  await run(
    env.DB,
    `INSERT INTO users (id, email, name, role, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?)`,
    id,
    input.email.trim().toLowerCase(),
    input.name.trim(),
    input.role ?? "admin",
    timestamp,
    timestamp,
  );
  const user = await findUserById(env, id);
  if (!user) throw new Error("Failed to create user");
  return user;
}

export async function setUserLastLogin(env: Env, userId: string): Promise<void> {
  await run(env.DB, "UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?", now(), now(), userId);
}

export async function createSession(
  env: Env,
  user: UserRow,
  meta: { userAgent: string; ip: string; days: number; elevatedAt?: number },
): Promise<{ token: string; session: SessionData }> {
  const token = randomToken(32);
  const key = await sessionKey(token);
  const createdAt = now();
  const expiresAt = createdAt + meta.days * 24 * 60 * 60 * 1000;
  const session: SessionData = {
    id: randomId("ses"),
    userId: user.id,
    email: user.email,
    role: user.role,
    csrf: randomToken(24),
    createdAt,
    expiresAt,
    userAgent: meta.userAgent.slice(0, 300),
    ip: meta.ip,
    ...(meta.elevatedAt ? { elevatedAt: meta.elevatedAt } : {}),
  };
  await env.KV.put(key, JSON.stringify(session), { expiration: Math.floor(expiresAt / 1000) });
  return { token, session };
}

export function writeSessionCookie(
  c: Context<AppEnv>,
  token: string,
  options: SessionCookieOptions,
): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: options.secure,
    sameSite: "Strict",
    path: "/",
    maxAge: options.days * 24 * 60 * 60,
  });
}

export function clearSessionCookie(c: Context<AppEnv>, secure: boolean): void {
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure, sameSite: "Strict" });
}

export async function readSessionToken(env: Env, token: string): Promise<SessionData | null> {
  const key = await sessionKey(token);
  const raw = await env.KV.get(key, "json");
  if (!raw) return null;
  const session = raw as SessionData;
  if (!session.expiresAt || session.expiresAt < Date.now()) {
    await env.KV.delete(key);
    return null;
  }
  return session;
}

export async function readSession(
  c: Context<AppEnv>,
  env: Env,
): Promise<SessionData | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const session = await readSessionToken(env, token);
  if (!session) return null;
  return session;
}

export async function destroySession(c: Context<AppEnv>, env: Env): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await env.KV.delete(await sessionKey(token));
}

export async function listSessions(env: Env, userId: string): Promise<SessionData[]> {
  const sessions: SessionData[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix: SESSION_PREFIX, limit: 1000, ...(cursor ? { cursor } : {}) });
    for (const key of page.keys) {
      const session = await env.KV.get<SessionData>(key.name, "json");
      if (session && session.userId === userId) sessions.push(session);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return sessions.sort((a, b) => b.createdAt - a.createdAt);
}

export async function revokeSession(env: Env, userId: string, sessionId: string): Promise<boolean> {
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix: SESSION_PREFIX, limit: 1000, ...(cursor ? { cursor } : {}) });
    for (const key of page.keys) {
      const session = await env.KV.get<SessionData>(key.name, "json");
      if (session && session.userId === userId && session.id === sessionId) {
        await env.KV.delete(key.name);
        return true;
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return false;
}

/**
 * Keep the current session signed in but refresh the email it displays.
 * Session records are the source of truth for the admin shell, so a primary
 * email change must be written back to the current session as well.
 */
export async function updateCurrentSessionEmail(
  c: Context<AppEnv>,
  env: Env,
  email: string,
): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return;
  const key = await sessionKey(token);
  const session = await env.KV.get<SessionData>(key, "json");
  if (!session) return;
  const updated: SessionData = { ...session, email };
  await env.KV.put(key, JSON.stringify(updated), {
    expiration: Math.floor(updated.expiresAt / 1000),
  });
  c.set("session", updated);
}

export async function revokeOtherSessions(
  env: Env,
  userId: string,
  keepSessionId: string,
): Promise<number> {
  let revoked = 0;
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix: SESSION_PREFIX, limit: 1000, ...(cursor ? { cursor } : {}) });
    for (const key of page.keys) {
      const session = await env.KV.get<SessionData>(key.name, "json");
      if (session && session.userId === userId && session.id !== keepSessionId) {
        await env.KV.delete(key.name);
        revoked += 1;
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return revoked;
}

export async function sessionDays(env: Env): Promise<number> {
  const security = await getSetting<{ sessionDays?: number }>(env, "security", {});
  const value = Number(security.sessionDays ?? 30);
  return Number.isFinite(value) ? Math.min(365, Math.max(1, value)) : 30;
}

export function isSecureRequest(c: Context<AppEnv>): boolean {
  return new URL(c.req.url).protocol === "https:";
}

export async function hashApiKey(key: string): Promise<string> {
  return sha256Hex(key);
}

export async function verifyApiKey(
  env: Env,
  rawKey: string,
): Promise<{ user: AuthUser; scopes: string[]; keyId: string } | null> {
  const hash = await hashApiKey(rawKey);
  const row = await first<{
    id: string;
    user_id: string | null;
    scopes: string;
    expires_at: number | null;
    revoked_at: number | null;
  }>(
    env.DB,
    "SELECT id, user_id, scopes, expires_at, revoked_at FROM api_keys WHERE key_hash = ?",
    hash,
  );
  if (!row || row.revoked_at || !row.user_id) return null;
  if (row.expires_at !== null && row.expires_at <= now()) return null;

  // Keys are bound to their creator. A key never authenticates as "the oldest
  // user" and never works for a disabled or non-owner account.
  const userRow = await findUserById(env, row.user_id);
  if (!isActiveOwner(userRow)) return null;

  let scopes: string[] = [];
  try {
    const parsed = JSON.parse(row.scopes);
    if (Array.isArray(parsed)) scopes = parsed.filter((scope) => typeof scope === "string");
  } catch {
    return null;
  }
  await run(env.DB, "UPDATE api_keys SET last_used_at = ? WHERE id = ?", now(), row.id);
  return { user: await toAuthUser(userRow), scopes, keyId: row.id };
}

export function assertCsrf(c: Context<AppEnv>): void {
  if (c.get("authMethod") !== "session") return;
  const method = c.req.method.toUpperCase();
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return;
  const session = c.get("session");
  const supplied = c.req.header("x-cfpress-csrf") ?? "";
  if (!session || !constantTimeEqual(session.csrf, supplied)) {
    throw new AppError(403, "csrf_failed", "Invalid CSRF token");
  }
}

export function assertScope(c: Context<AppEnv>, scope: string): void {
  if (c.get("authMethod") !== "api-key") return;
  const scopes = c.get("apiKeyScopes");
  if (!scopes.includes(scope)) {
    throw new AppError(403, "missing_scope", `API key is missing the ${scope} scope`);
  }
}

/** How long a passkey/OTP re-authentication unlocks sensitive actions. */
export const STEP_UP_TTL_MS = 10 * 60 * 1000;

export function isStepUpFresh(session: SessionData | null | undefined): boolean {
  if (!session?.elevatedAt) return false;
  return Date.now() - session.elevatedAt < STEP_UP_TTL_MS;
}

/**
 * Sensitive owner actions (credential rotation, destructive restores, update
 * application) require a recent passkey or email-OTP re-authentication. API
 * keys never satisfy step-up; those routes are session-only.
 */
export function requireStepUp(c: Context<AppEnv>): void {
  if (c.get("authMethod") !== "session") {
    throw new AppError(403, "session_required", "This action requires an owner session");
  }
  if (!isStepUpFresh(c.get("session"))) {
    throw new AppError(403, "step_up_required", "Re-authenticate to continue");
  }
}

/** Persist a successful step-up on the current session without signing out. */
export async function elevateSession(c: Context<AppEnv>, env: Env): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) throw new AppError(401, "unauthorized", "Authentication required");
  const key = await sessionKey(token);
  const session = await env.KV.get<SessionData>(key, "json");
  if (!session) throw new AppError(401, "unauthorized", "Session expired");
  const updated: SessionData = { ...session, elevatedAt: now() };
  await env.KV.put(key, JSON.stringify(updated), {
    expiration: Math.floor(updated.expiresAt / 1000),
  });
  c.set("session", updated);
}
