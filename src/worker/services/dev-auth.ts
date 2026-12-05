import type { Context } from "hono";
import type { AppEnv, Env } from "../env";
import type { UserRow } from "../../shared/types";
import { first, setSetting } from "../db/client";
import { createUser } from "./auth";
import { isSetupComplete } from "./settings";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Development auto-login is an explicitly opt-in convenience for local work.
 *
 * It must never be reachable on a deployed Worker, so it only activates when:
 *  - the operator set DEV_AUTO_LOGIN=true (deliberately, in a gitignored config)
 *  - APP_ENV is "development"
 *  - the request host is loopback
 *
 * The committed wrangler.jsonc used by the one-click deploy carries neither the
 * flag nor a loopback host, so production keeps its full authentication flow.
 */
export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return LOOPBACK_HOSTS.has(host) || host.endsWith(".localhost");
}

export function isDevAutoLogin(env: Env, hostname: string): boolean {
  return (
    env.APP_ENV === "development" && env.DEV_AUTO_LOGIN === "true" && isLoopbackHostname(hostname)
  );
}

/**
 * Returns the owner account used for local development, creating it (and
 * completing setup) on a fresh or wiped database so `/admin/` opens directly.
 */
export async function resolveDevUser(env: Env, c: Context<AppEnv>): Promise<UserRow> {
  let user = await first<UserRow>(
    env.DB,
    "SELECT * FROM users WHERE role = 'owner' AND status = 'active' ORDER BY created_at ASC LIMIT 1",
  );

  if (!user) {
    user = await createUser(env, {
      email: "dev@cfpress.local",
      name: "Local Developer",
      role: "owner",
    });
  }

  if (!(await isSetupComplete(env))) {
    const origin = new URL(c.req.url).origin;
    // Intentionally leave canonical_host empty so public routes do not redirect
    // localhost/127.0.0.1 requests to an https canonical host.
    await Promise.all([
      setSetting(env, "site_name", "CFPress Dev"),
      setSetting(env, "site_url", origin),
      setSetting(env, "security", { sessionDays: 30 }),
      setSetting(env, "setup_complete", true),
    ]);
  }

  return user;
}
