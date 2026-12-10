import { describe, expect, it, beforeAll } from "vitest";
import { env, SELF } from "cloudflare:test";
import { ensureMigrations } from "../src/worker/db/migrations";
import { sha256Hex } from "../src/worker/lib/crypto";

const OWNER_EMAIL = "owner@example.com";

let sessionCookie: string;
let csrfToken: string;
let ownerId: string;

async function getCookie(res: Response, name: string): Promise<string | null> {
  const cookies = res.headers.get("set-cookie") ?? "";
  const match = cookies.match(new RegExp(`${name}=([^;]+)`));
  return match ? match[1] : null;
}

function authHeaders(): Record<string, string> {
  return { "x-cfpress-csrf": csrfToken, Cookie: sessionCookie, "Content-Type": "application/json" };
}

function bearer(key: string): Record<string, string> {
  return { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
}

async function createApiKey(scopes: string[], expiresInDays?: number): Promise<string> {
  const res = await SELF.fetch("http://localhost/api/admin/api-keys", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ name: `test-${scopes.join("-")}`, scopes, ...(expiresInDays ? { expiresInDays } : {}) }),
  });
  expect(res.status).toBe(201);
  const data = (await res.json()) as { data: { key: string } };
  return data.data.key;
}

describe("Admin hardening", () => {
  beforeAll(async () => {
    await ensureMigrations(env.DB);
    // A legacy second admin must be neutralised by setup, not left able to sign in.
    const timestamp = Date.now();
    await env.DB.prepare(
      `INSERT INTO users (id, email, name, role, status, created_at, updated_at)
       VALUES ('usr_legacy_admin', 'legacy@example.com', 'Legacy Admin', 'admin', 'active', ?, ?)`,
    )
      .bind(timestamp, timestamp)
      .run();

    const res = await SELF.fetch("http://localhost/api/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        setupToken: env.SETUP_TOKEN,
        siteName: "Hardening Site",
        siteTagline: "Test",
        adminEmail: OWNER_EMAIL,
        adminName: "Owner",
      }),
    });
    expect(res.status).toBe(201);
    const data = (await res.json()) as { data: { session: { csrf: string } } };
    csrfToken = data.data.session.csrf;
    const cookie = await getCookie(res, "cfpress_session");
    expect(cookie).toBeTruthy();
    sessionCookie = `cfpress_session=${cookie}`;

    const owner = await env.DB.prepare("SELECT id FROM users WHERE email = ?")
      .bind(OWNER_EMAIL)
      .first<{ id: string }>();
    expect(owner?.id).toBeTruthy();
    ownerId = owner!.id;
  });

  it("setup keeps exactly one active owner and disables legacy admins", async () => {
    const active = await env.DB.prepare("SELECT COUNT(*) AS count FROM users WHERE status = 'active'")
      .first<{ count: number }>();
    expect(active?.count).toBe(1);
    const owners = await env.DB.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'owner' AND status = 'active'")
      .first<{ count: number }>();
    expect(owners?.count).toBe(1);
    const legacy = await env.DB.prepare("SELECT role, status FROM users WHERE id = 'usr_legacy_admin'")
      .first<{ role: string; status: string }>();
    expect(legacy?.status).toBe("disabled");
  });

  it("API keys are bound to the owner that created them", async () => {
    const key = await createApiKey(["content:read"], 30);
    expect(key.startsWith("cfp_")).toBe(true);

    const row = await env.DB.prepare(
      "SELECT user_id, created_by, expires_at FROM api_keys WHERE key_hash = ?",
    )
      .bind(await sha256Hex(key))
      .first<{ user_id: string | null; created_by: string | null; expires_at: number | null }>();
    expect(row?.user_id).toBe(ownerId);
    expect(row?.created_by).toBe(ownerId);
    expect(row?.expires_at).not.toBeNull();
    expect(row!.expires_at!).toBeGreaterThan(Date.now());
  });

  it("API key scopes gate writes and session-only routes", async () => {
    const key = await createApiKey(["content:read"]);

    const read = await SELF.fetch("http://localhost/api/admin/pages", { headers: bearer(key) });
    expect(read.status).toBe(200);

    const write = await SELF.fetch("http://localhost/api/admin/pages", {
      method: "POST",
      headers: bearer(key),
      body: JSON.stringify({ title: "Nope", slug: "nope", path: "/nope" }),
    });
    expect(write.status).toBe(403);
    expect(((await write.json()) as { error: { code: string } }).error.code).toBe("missing_scope");

    for (const [method, path] of [
      ["GET", "/api/admin/api-keys"],
      ["POST", "/api/admin/recovery-codes"],
      ["POST", "/api/admin/backup/restore"],
      ["POST", "/api/admin/update/apply"],
    ] as const) {
      const res = await SELF.fetch(`http://localhost${path}`, {
        method,
        headers: bearer(key),
        ...(method === "POST" ? { body: JSON.stringify({}) } : {}),
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("session_required");
    }
  });

  it("an API key stops working once the owner is disabled", async () => {
    const key = await createApiKey(["content:read"]);
    await env.DB.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").bind(ownerId).run();
    try {
      const res = await SELF.fetch("http://localhost/api/admin/pages", { headers: bearer(key) });
      expect(res.status).toBe(401);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_api_key");
    } finally {
      await env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ?").bind(ownerId).run();
    }
    const ok = await SELF.fetch("http://localhost/api/admin/pages", { headers: bearer(key) });
    expect(ok.status).toBe(200);
  });

  it("expired and unbound API keys are rejected", async () => {
    const expired = await createApiKey(["content:read"]);
    await env.DB.prepare("UPDATE api_keys SET expires_at = ? WHERE key_hash = ?")
      .bind(Date.now() - 1000, await sha256Hex(expired))
      .run();
    const expiredRes = await SELF.fetch("http://localhost/api/admin/pages", { headers: bearer(expired) });
    expect(expiredRes.status).toBe(401);

    const unbound = "cfp_unbound_test_key";
    await env.DB.prepare(
      "INSERT INTO api_keys (id, name, key_prefix, key_hash, scopes, user_id, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)",
    )
      .bind("key_unbound", "unbound", unbound.slice(0, 12), await sha256Hex(unbound), JSON.stringify(["content:read"]), Date.now())
      .run();
    const unboundRes = await SELF.fetch("http://localhost/api/admin/pages", { headers: bearer(unbound) });
    expect(unboundRes.status).toBe(401);
  });

  it("OTP verification locks out after five wrong attempts", async () => {
    const code = "123456";
    const timestamp = Date.now();
    await env.DB.prepare(
      `INSERT INTO auth_challenges (id, kind, user_id, email, token_hash, challenge, payload, expires_at, created_at)
       VALUES (?, 'otp', ?, ?, ?, '', '{}', ?, ?)`,
    )
      .bind("chl_otp_lockout", ownerId, OWNER_EMAIL, await sha256Hex(code), timestamp + 10 * 60 * 1000, timestamp)
      .run();

    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await SELF.fetch("http://localhost/api/auth/otp/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: OWNER_EMAIL, code: "000000" }),
      });
      expect(res.status).toBe(400);
    }

    const correct = await SELF.fetch("http://localhost/api/auth/otp/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: OWNER_EMAIL, code }),
    });
    // The challenge was consumed after the fifth failure.
    expect(correct.status).toBe(400);
    expect(((await correct.json()) as { error: { code: string } }).error.code).toBe("invalid_code");
  });

  it("sensitive actions require a fresh step-up, and email OTP elevates the session", async () => {
    const token = sessionCookie.replace("cfpress_session=", "");
    const key = `session:${await sha256Hex(token)}`;
    const session = await env.KV.get<Record<string, unknown>>(key, "json");
    expect(session).toBeTruthy();
    await env.KV.put(key, JSON.stringify({ ...session, elevatedAt: Date.now() - 11 * 60 * 1000 }));

    const status = await SELF.fetch("http://localhost/api/auth/step-up/status", { headers: authHeaders() });
    expect(status.status).toBe(200);
    expect(((await status.json()) as { data: { elevated: boolean } }).data.elevated).toBe(false);

    const blocked = await SELF.fetch("http://localhost/api/admin/settings/security", {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify({ sessionDays: 30, canonicalHost: "localhost" }),
    });
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe("step_up_required");

    const code = "654321";
    const timestamp = Date.now();
    await env.DB.prepare(
      `INSERT INTO auth_challenges (id, kind, user_id, email, token_hash, challenge, payload, expires_at, created_at)
       VALUES (?, 'otp', ?, ?, ?, '', '{"stepUp":true}', ?, ?)`,
    )
      .bind("chl_step_up", ownerId, OWNER_EMAIL, await sha256Hex(code), timestamp + 10 * 60 * 1000, timestamp)
      .run();

    const verify = await SELF.fetch("http://localhost/api/auth/step-up/otp/verify", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ code }),
    });
    expect(verify.status).toBe(200);
    expect(((await verify.json()) as { data: { elevated: boolean } }).data.elevated).toBe(true);

    const allowed = await SELF.fetch("http://localhost/api/admin/settings/security", {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify({ sessionDays: 30, canonicalHost: "localhost" }),
    });
    expect(allowed.status).toBe(200);
  });

  it("AI completion is session-gated and validates input before calling a provider", async () => {
    const anonymous = await SELF.fetch("http://localhost/api/admin/ai/complete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "Write a tagline" }),
    });
    expect(anonymous.status).toBe(401);

    const invalid = await SELF.fetch("http://localhost/api/admin/ai/complete", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ prompt: "" }),
    });
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as { error: { code: string } }).error.code).toBe("validation_error");
  });
});
