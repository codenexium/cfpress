import type { Hono } from "hono";
import type { AppEnv } from "../env";
import { all, getSetting } from "../db/client";
import { appliedMigrations, bundledMigrationNames } from "../db/migrations";
import { ok } from "../lib/response";

export function registerSystemRoutes(app: Hono<AppEnv>): void {
  app.get("/api/system/health", async (c) => {
    const started = Date.now();
    let db = false;
    try {
      await c.env.DB.prepare("SELECT 1 AS ok").first();
      db = true;
    } catch {
      db = false;
    }
    const files = await appliedMigrations(c.env.DB);
    const setupComplete = await getSetting<boolean>(c.env, "setup_complete", false);
    return ok(c, {
      status: db ? "ok" : "degraded",
      app: "cfpress",
      version: c.env.CFPRESS_VERSION ?? "0.1.0",
      environment: c.env.APP_ENV ?? "production",
      setupComplete,
      database: db,
      migrations: {
        applied: files,
        bundled: bundledMigrationNames(),
        pending: bundledMigrationNames().filter((name) => !files.includes(name)),
      },
      latencyMs: Date.now() - started,
      timestamp: new Date().toISOString(),
    });
  });

  app.get("/api/system/capabilities", async (c) => {
    const settings = await all<{ key: string; value: string }>(
      c.env.DB,
      "SELECT key, value FROM settings WHERE key IN ('email_config', 'ai_config')",
    );
    const values = Object.fromEntries(settings.map((row) => [row.key, row.value]));
    return ok(c, {
      ai: Boolean(c.env.AI),
      email: Boolean(c.env.EMAIL),
      kv: Boolean(c.env.KV),
      assets: Boolean(c.env.ASSETS),
      marketplace: c.env.MARKETPLACE_BASE_URL ?? "https://codenexium.com",
      configuredEmail: values.email_config ? JSON.parse(values.email_config) : null,
      configuredAi: values.ai_config ? JSON.parse(values.ai_config) : null,
    });
  });

  app.get("/robots.txt", async (c) => {
    const siteUrl = await getSetting<string>(c.env, "site_url", "");
    const lines = ["User-agent: *", "Allow: /", "Disallow: /admin/", "Disallow: /api/", "Disallow: /media/raw/"];
    if (siteUrl) lines.push("", `Sitemap: ${siteUrl.replace(/\/$/, "")}/sitemap.xml`);
    return c.text(lines.join("\n"), 200, { "Content-Type": "text/plain; charset=utf-8" });
  });
}
