import type { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../env";
import type { PluginManifest } from "../../shared/schemas";
import { pluginInstallSchema } from "../../shared/schemas";
import { PLUGIN_TABLE_PREFIX } from "../../shared/constants";
import { unzipSync } from "fflate";
import { all, first, logActivity, now, run } from "../db/client";
import { AppError, ok } from "../lib/response";
import { rateLimit } from "../lib/rate-limit";
import { assertCsrf, requestIp, requireStepUp } from "../services/auth";
import { fetchOutbound, isSingleEmailAddress, sanitizeMailHeader } from "../lib/outbound";
import {
  endpointPath,
  getActivePlugin,
  installPlugin,
  pluginDataTables,
  pluginTurnstileSecret,
  validatePlugin,
  verifyLicense,
} from "../services/plugins";
import { invalidatePublishedContent } from "../services/publish";
import { sendEmail } from "../services/email";
import { completePrompt } from "../services/ai";

function pluginView(row: {
  id: string;
  slug: string;
  name: string;
  version: string;
  author: string;
  description: string;
  manifest_json: string;
  status: string;
  license_status: string;
  installed_at: number;
  updated_at: number;
}): Record<string, unknown> {
  let manifest: PluginManifest | null = null;
  try {
    manifest = JSON.parse(row.manifest_json) as PluginManifest;
  } catch {
    manifest = null;
  }
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    version: row.version,
    author: row.author,
    description: row.description,
    status: row.status,
    licenseStatus: row.license_status,
    installedAt: new Date(row.installed_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    manifest,
  };
}

function tablePrefix(slug: string): string {
  return `${PLUGIN_TABLE_PREFIX}${slug.replace(/-/g, "_")}_`;
}

function interpolate(value: string, body: Record<string, unknown>, settings: Record<string, unknown> = {}): string {
  let output = value;
  // Two resolution passes let settings values (email/webhook templates) contain
  // their own {{field}} tokens. The loop is capped to stop self-referential
  // templates from spinning.
  for (let pass = 0; pass < 3; pass += 1) {
    const next = output.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
      const scope = key.startsWith("settings.") ? settings : body;
      const path = key.startsWith("settings.") ? key.slice("settings.".length) : key;
      const raw = path.split(".").reduce<unknown>((current, part) => {
        return current && typeof current === "object" ? (current as Record<string, unknown>)[part] : "";
      }, scope);
      return raw === undefined || raw === null ? "" : String(raw).slice(0, 10_000);
    });
    if (next === output) return next;
    output = next;
  }
  return output;
}

async function pluginSettingsValue(env: AppEnv["Bindings"], slug: string): Promise<Record<string, unknown>> {
  const value = await env.KV.get(`plugin:${slug}:settings`, "json");
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function notificationEnabled(expression: string, settings: Record<string, unknown>): boolean {
  if (!expression) return true;
  const template = expression.includes("{{") ? expression : `{{${expression}}}`;
  const value = interpolate(template, {}, settings).trim().toLowerCase();
  return Boolean(value) && !["false", "0", "no", "off"].includes(value);
}

async function requirePluginAdmin(c: Context<AppEnv>): Promise<void> {
  if (c.get("user")) {
    assertCsrf(c);
    return;
  }
  throw new AppError(401, "unauthorized", "Sign in to access this plugin endpoint");
}

export async function runD1(
  c: Context<AppEnv>,
  slug: string,
  handler: Extract<PluginManifest["endpoints"][number]["handler"], { type: "d1" }>,
  body: Record<string, unknown>,
): Promise<unknown> {
  const prefix = tablePrefix(slug);
  if (!handler.table.startsWith(prefix) || !/^[a-z][a-z0-9_]*$/.test(handler.table)) {
    throw new AppError(400, "plugin_sql_rejected", "Invalid plugin table");
  }
  const where = { ...handler.where };
  const whereKeys = Object.keys(where).filter((key) => /^[a-z][a-z0-9_]*$/.test(key));
  // Values may be literals, `:param` (resolved from the request body/query) or
  // `?:param` (resolved when present, omitted when absent).
  const whereEntries: Array<{ key: string; value: unknown }> = [];
  for (const key of whereKeys) {
    const raw = where[key] ?? "";
    let optional = false;
    let token = raw;
    if (typeof token === "string" && token.startsWith("?:")) {
      optional = true;
      // Keep the colon so the parameter is resolved from the request body.
      token = token.slice(1);
    }
    let value: unknown = token;
    if (typeof token === "string" && token.startsWith(":")) {
      const fromBody = body[token.slice(1)];
      if (fromBody !== undefined && fromBody !== "") value = fromBody;
      else if (optional) continue;
    }
    whereEntries.push({ key, value });
  }
  const whereSql = whereEntries.length ? ` WHERE ${whereEntries.map((entry) => `${entry.key} = ?`).join(" AND ")}` : "";
  const whereValues = whereEntries.map((entry) => entry.value);

  if (handler.operation === "select") {
    const columns = handler.columns.filter((column) => /^[a-z][a-z0-9_]*$/.test(column));
    const conditions = whereEntries.map((entry) => `${entry.key} = ?`);
    const params: unknown[] = [...whereValues];
    const q = typeof body.q === "string" ? body.q.trim().slice(0, 200) : "";
    const searchColumns = handler.searchColumns.filter((column) => /^[a-z][a-z0-9_]*$/.test(column));
    if (q && searchColumns.length) {
      conditions.push(`(${searchColumns.map((column) => `${column} LIKE ?`).join(" OR ")})`);
      for (const _column of searchColumns) params.push(`%${q}%`);
    }
    const filterSql = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";

    let order = handler.orderBy ? ` ORDER BY ${handler.orderBy}` : "";
    const requestedSort = typeof body.sort === "string" ? body.sort : "";
    if (requestedSort && handler.sortableColumns.includes(requestedSort)) {
      const direction = String(body.dir ?? "").toLowerCase() === "asc" ? "ASC" : "DESC";
      order = ` ORDER BY ${requestedSort} ${direction}`;
    }

    const maxLimit = Math.min(handler.limit, 500);
    const requestedLimit = Number(body.limit);
    const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
      ? Math.min(Math.floor(requestedLimit), maxLimit)
      : maxLimit;
    const requestedOffset = Number(body.offset);
    const offset = Number.isFinite(requestedOffset) && requestedOffset > 0
      ? Math.min(Math.floor(requestedOffset), 1_000_000)
      : 0;

    const rows = await all<Record<string, unknown>>(
      c.env.DB,
      `SELECT ${columns.length ? columns.join(", ") : "*"} FROM ${handler.table}${filterSql}${order} LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    );
    const wantsTotal = body.withTotal === "1" || body.withTotal === 1 || body.withTotal === true;
    if (!wantsTotal) return { rows };
    const total = await first<{ count: number }>(
      c.env.DB,
      `SELECT COUNT(*) AS count FROM ${handler.table}${filterSql}`,
      ...params,
    );
    return { rows, total: total?.count ?? rows.length, limit, offset };
  }

  if (handler.operation === "insert" || handler.operation === "insertMany") {
    // System columns are writable only for admin endpoints that explicitly opt
    // in (imports and restores). Validation enforces the auth rule; this guard
    // keeps older/edge manifests honest at runtime.
    const allowSystem = handler.allowSystemColumns && Boolean(c.get("user"));
    const isSystemColumn = (key: string) => ["id", "created_at", "updated_at"].includes(key);

    const rowValues = (row: Record<string, unknown>): Record<string, unknown> => {
      const values: Record<string, unknown> = { ...handler.values };
      for (const [key, value] of Object.entries(row)) {
        // When a manifest declares `fields`, the request body may only write
        // those columns. Values hard-coded in the manifest are always applied.
        if (handler.fields.length && !handler.fields.includes(key)) continue;
        values[key] = value;
      }
      const allowed = Object.keys(values).filter(
        (key) =>
          /^[a-z][a-z0-9_]*$/.test(key) &&
          (allowSystem || !isSystemColumn(key)) &&
          values[key] !== undefined,
      );
      if (!allowed.length) throw new AppError(400, "plugin_request", "No values supplied");
      return { ...Object.fromEntries(allowed.map((key) => [key, values[key]])) };
    };

    if (handler.operation === "insert") {
      const values = rowValues(body);
      const keys = Object.keys(values);
      const result = await run(
        c.env.DB,
        `INSERT INTO ${handler.table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
        ...keys.map((key) => values[key]),
      );
      // Append-only tables (analytics, logs) can declare a retention window.
      // Pruning on write keeps the table bounded without a separate cron.
      const pruneColumn = handler.pruneColumn ?? "";
      const pruneAfterDays = handler.pruneAfterDays ?? 0;
      if (pruneColumn && pruneAfterDays > 0) {
        await run(
          c.env.DB,
          `DELETE FROM ${handler.table} WHERE ${pruneColumn} < ?`,
          now() - pruneAfterDays * 24 * 60 * 60 * 1000,
        );
      }
      return { inserted: true, id: result.meta.last_row_id };
    }

    if (!Array.isArray(body.rows)) {
      throw new AppError(400, "plugin_request", "Bulk inserts require a rows array");
    }
    if (body.rows.length > handler.maxRows) {
      throw new AppError(400, "plugin_request", `At most ${handler.maxRows} rows can be inserted at once`);
    }
    const statements: D1PreparedStatement[] = [];
    for (const raw of body.rows) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new AppError(400, "plugin_request", "Every row must be an object");
      }
      const values = rowValues(raw as Record<string, unknown>);
      const keys = Object.keys(values);
      const verb = handler.ignoreConflicts ? "INSERT OR IGNORE INTO" : "INSERT INTO";
      statements.push(
        c.env.DB
          .prepare(`${verb} ${handler.table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`)
          .bind(...keys.map((key) => values[key])),
      );
    }
    if (!statements.length) throw new AppError(400, "plugin_request", "No rows supplied");
    const results = await c.env.DB.batch(statements);
    const inserted = results.reduce((total, result) => total + (result.meta.changes ?? 0), 0);
    return { inserted, skipped: statements.length - inserted, rows: statements.length };
  }

  if (handler.operation === "update") {
    if (!whereEntries.length) throw new AppError(400, "plugin_request", "An update requires a WHERE clause");
    const values: Record<string, unknown> = { ...handler.values };
    for (const [key, value] of Object.entries(body)) {
      if (handler.fields.length && !handler.fields.includes(key)) continue;
      values[key] = value;
    }
    const keys = Object.keys(values).filter(
      (key) => /^[a-z][a-z0-9_]*$/.test(key) && !["id", "created_at", "updated_at"].includes(key),
    );
    if (!keys.length) throw new AppError(400, "plugin_request", "No values supplied");
    const result = await run(
      c.env.DB,
      `UPDATE ${handler.table} SET ${keys.map((key) => `${key} = ?`).join(", ")}${whereSql}`,
      ...keys.map((key) => values[key]),
      ...whereValues,
    );
    return { updated: result.meta.changes ?? 0 };
  }

  if (!whereEntries.length) throw new AppError(400, "plugin_request", "A delete requires a WHERE clause");
  const result = await run(c.env.DB, `DELETE FROM ${handler.table}${whereSql}`, ...whereValues);
  return { deleted: result.meta.changes ?? 0 };
}

async function verifyTurnstile(env: AppEnv["Bindings"], slug: string, token: string): Promise<void> {
  if (!token) throw new AppError(400, "turnstile_required", "Complete the challenge before submitting");
  const secret = await pluginTurnstileSecret(env, slug);
  if (!secret) throw new AppError(503, "turnstile_not_configured", "Turnstile is not configured for this plugin");
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ secret, response: token }).toString(),
  });
  const data = (await response.json().catch(() => ({}))) as { success?: boolean };
  if (!data.success) throw new AppError(400, "turnstile_failed", "The challenge could not be verified");
}

function pathToRegex(pattern: string): { regex: RegExp; paramNames: string[] } {
  const paramNames: string[] = [];
  const source = pattern
    .replace(/:([a-zA-Z][a-zA-Z0-9_]*)/g, (_match, name: string) => {
      paramNames.push(name);
      return "([^/]+)";
    })
    .replace(/\//g, "\\/");
  return { regex: new RegExp(`^${source}$`), paramNames };
}

function matchEndpointPath(pattern: string, path: string): Record<string, string> | null {
  const { regex, paramNames } = pathToRegex(pattern);
  const match = regex.exec(path);
  if (!match) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < paramNames.length; i += 1) {
    const name = paramNames[i];
    const value = match[i + 1];
    if (name === undefined || value === undefined) continue;
    params[name] = value;
  }
  return params;
}

async function executeEndpoint(c: Context<AppEnv>, slug: string, path: string): Promise<Response> {
  const plugin = await getActivePlugin(c.env, slug);
  if (!plugin) throw new AppError(404, "plugin_not_found", "Plugin is not active");
  const method = c.req.method.toUpperCase();

  let matched: { endpoint: typeof plugin.manifest.endpoints[number]; params: Record<string, string> } | null = null;
  for (const candidate of plugin.manifest.endpoints) {
    if (candidate.method !== method) continue;
    const params = matchEndpointPath(endpointPath(candidate.path), path);
    if (params === null) continue;
    matched = { endpoint: candidate, params };
    break;
  }
  if (!matched) throw new AppError(404, "plugin_endpoint_not_found", "Plugin endpoint not found");
  const { endpoint, params } = matched;

  if (endpoint.sameOrigin) {
    const expectedOrigin = new URL(c.req.url).origin;
    const source = c.req.header("origin") || c.req.header("referer") || "";
    if (source) {
      let actualOrigin = "";
      try {
        actualOrigin = new URL(source).origin;
      } catch {
        throw new AppError(403, "forbidden_origin", "The request origin could not be verified");
      }
      if (actualOrigin !== expectedOrigin) {
        throw new AppError(403, "forbidden_origin", "This endpoint only accepts same-origin requests");
      }
    }
  }

  if (endpoint.auth === "admin" || endpoint.handler.type === "ai") await requirePluginAdmin(c);

  const limit = await rateLimit(c.env, `plugin:${slug}:${requestIp(c)}`, 60, 60);
  if (!limit.allowed) throw new AppError(429, "rate_limited", `Try again in ${limit.retryAfter} seconds`);

  const body = method === "GET" || method === "DELETE"
    ? { ...Object.fromEntries(new URL(c.req.url).searchParams), ...params }
    : { ...((await c.req.json().catch(() => ({}))) as Record<string, unknown>), ...params };
  if (endpoint.turnstile) {
    const token = String(body["cf-turnstile-response"] ?? body.turnstileToken ?? "");
    await verifyTurnstile(c.env, slug, token);
  }

  const handler = endpoint.handler;
  switch (handler.type) {
    case "d1":
      return ok(c, await runD1(c, slug, handler, body));
    case "kv": {
      const suffix = interpolate(handler.key, body);
      if (suffix.length > 500) throw new AppError(400, "plugin_request", "The plugin key is too long");
      const key = `plugin:${slug}:${suffix}`;
      if (handler.operation === "get") return ok(c, { value: await c.env.KV.get(key, "json") });
      if (handler.operation === "delete") {
        await c.env.KV.delete(key);
        return ok(c, { deleted: true });
      }
      await c.env.KV.put(key, JSON.stringify(handler.value ?? body), handler.ttl ? { expirationTtl: handler.ttl } : undefined);
      return ok(c, { saved: true });
    }
    case "email": {
      const settings = await pluginSettingsValue(c.env, slug);
      if (!notificationEnabled(handler.enabledWhen, settings)) {
        return ok(c, { skipped: true, reason: "disabled" });
      }
      const to = interpolate(handler.to, body, settings).trim();
      if (!to) return ok(c, { skipped: true, reason: "no_recipient" });
      if (!isSingleEmailAddress(to)) {
        throw new AppError(400, "plugin_invalid_recipient", "The email recipient is not a single valid address");
      }
      // Email is a high-abuse surface: cap it far below the generic endpoint
      // budget so a public form cannot be turned into a bulk mail relay.
      const emailLimit = await rateLimit(c.env, `plugin-email:${slug}:${requestIp(c)}`, 10, 10 * 60);
      if (!emailLimit.allowed) {
        throw new AppError(429, "rate_limited", `Try again in ${emailLimit.retryAfter} seconds`);
      }
      const replyTo = interpolate(handler.replyTo, body, settings).trim();
      const result = await sendEmail(c.env, {
        to,
        subject: sanitizeMailHeader(interpolate(handler.subject, body, settings), 240) || "Plugin notification",
        html: interpolate(handler.html, body, settings),
        ...(isSingleEmailAddress(replyTo) ? { replyTo } : {}),
        kind: `plugin:${slug}`,
      });
      if (!result.ok) throw new AppError(502, "email_failed", result.error ?? "Email failed");
      return ok(c, { sent: true });
    }
    case "webhook": {
      const settings = await pluginSettingsValue(c.env, slug);
      if (!notificationEnabled(handler.enabledWhen, settings)) {
        return ok(c, { skipped: true, reason: "disabled" });
      }
      const url = interpolate(handler.url, body, settings).trim();
      if (!url) return ok(c, { skipped: true, reason: "no_url" });
      if (!/^https:\/\//i.test(url)) {
        throw new AppError(400, "plugin_request", "Webhook URL must start with https://");
      }
      const payload = JSON.stringify({ ...handler.body, ...body, plugin: slug });
      if (payload.length > 256 * 1024) {
        throw new AppError(413, "too_large", "The webhook payload exceeds 256 KB");
      }
      const response = await fetchOutbound(url, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": `CFPress-Plugin/${slug}` },
        body: payload,
        readBody: false,
        timeoutMs: 10_000,
      });
      return ok(c, { forwarded: true, status: response.response.status });
    }
    case "turnstile":
      return ok(c, { success: true });
    case "ai": {
      const settings = await pluginSettingsValue(c.env, slug);
      const aiLimit = await rateLimit(c.env, `plugin-ai:${slug}:${requestIp(c)}`, 10, 10 * 60);
      if (!aiLimit.allowed) {
        throw new AppError(429, "rate_limited", `Try again in ${aiLimit.retryAfter} seconds`);
      }
      const prompt = interpolate(handler.prompt, body, settings).trim();
      if (!prompt) throw new AppError(400, "plugin_request", "The AI prompt is empty");
      const system = handler.system ? interpolate(handler.system, body, settings) : "";
      const result = await completePrompt(c.env, {
        prompt,
        ...(system ? { system } : {}),
        mode: handler.mode,
        maxTokens: handler.maxTokens,
        temperature: handler.temperature,
        kind: `plugin:${slug}`,
        createdBy: c.get("user")?.id ?? null,
      });
      return ok(c, {
        generationId: result.generationId,
        provider: result.provider,
        model: result.model,
        text: result.text,
        json: result.json,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
      });
    }
    case "response":
      return ok(c, handler.body);
  }
}

export function registerPluginRoutes(app: Hono<AppEnv>): void {
  app.get("/api/admin/plugins", async (c) => {
    const rows = await all<{
      id: string;
      slug: string;
      name: string;
      version: string;
      author: string;
      description: string;
      manifest_json: string;
      status: string;
      license_status: string;
      installed_at: number;
      updated_at: number;
    }>(c.env.DB, "SELECT * FROM plugins ORDER BY installed_at DESC");
    return ok(c, { items: rows.map(pluginView) });
  });

  app.get("/api/admin/plugins/:slug", async (c) => {
    const row = await first<{
      id: string;
      slug: string;
      name: string;
      version: string;
      author: string;
      description: string;
      manifest_json: string;
      status: string;
      license_status: string;
      installed_at: number;
      updated_at: number;
    }>(c.env.DB, "SELECT * FROM plugins WHERE slug = ?", c.req.param("slug"));
    if (!row) throw new AppError(404, "not_found", "Plugin not found");
    return ok(c, { plugin: pluginView(row) });
  });

  app.post("/api/admin/plugins/install", async (c) => {
    requireStepUp(c);
    const body = pluginInstallSchema.parse(await c.req.json());
    const result = await installPlugin(c.env, body.manifest, {
      licenseKey: body.licenseKey,
      source: body.source,
    });
    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "plugin.install",
      entityType: "plugin",
      entityId: result.slug,
      detail: { version: result.version, source: body.source },
      ip: requestIp(c),
    });
    return ok(c, result, 201);
  });

  app.post("/api/admin/plugins/upload", async (c) => {
    requireStepUp(c);
    const contentType = c.req.header("content-type") ?? "";
    let manifest: unknown;
    let files: Record<string, Uint8Array> | null = null;
    const licenseKey = c.req.query("licenseKey") ?? "";
    if (contentType.includes("application/zip")) {
      const buffer = new Uint8Array(await c.req.arrayBuffer());
      if (buffer.byteLength > 5 * 1024 * 1024) throw new AppError(413, "too_large", "Plugin package exceeds 5 MB");
      // Refuse oversized entries *before* decompressing them, so a small zip
      // bomb cannot exhaust Worker memory inside unzipSync.
      let expandedSize = 0;
      let oversized = false;
      try {
        files = unzipSync(buffer, {
          filter: (info) => {
            if (info.originalSize > 15 * 1024 * 1024) {
              oversized = true;
              return false;
            }
            expandedSize += info.originalSize;
            if (expandedSize > 15 * 1024 * 1024) {
              oversized = true;
              return false;
            }
            return true;
          },
        });
      } catch (err) {
        console.error("PLUGIN_UPLOAD_UNZIP_ERROR", {
          requestId: c.get("requestId"),
          bufferSize: buffer.byteLength,
          error: err instanceof Error ? err.message : String(err),
        });
        throw new AppError(400, "invalid_plugin", "The plugin package is not a valid ZIP archive");
      }
      if (oversized) throw new AppError(413, "too_large", "The expanded plugin package exceeds 15 MB");
      const entry = Object.entries(files).find(([name]) => name.endsWith("cfpress-plugin.json"));
      if (!entry) throw new AppError(400, "invalid_plugin", "The archive does not contain cfpress-plugin.json");
      try {
        manifest = JSON.parse(new TextDecoder().decode(entry[1]));
      } catch {
        throw new AppError(400, "invalid_plugin", "cfpress-plugin.json is not valid JSON");
      }
    } else {
      const body = (await c.req.json()) as { manifest?: unknown } & Record<string, unknown>;
      manifest = body.manifest ?? body;
    }
    let result: { id: string; slug: string; version: string; licenseStatus: string };
    try {
      result = await installPlugin(c.env, manifest, { licenseKey, source: "upload" });
    } catch (err) {
      console.error("PLUGIN_UPLOAD_INSTALL_ERROR", {
        requestId: c.get("requestId"),
        slug:
          typeof manifest === "object" && manifest !== null
            ? (manifest as { slug?: string }).slug
            : "unknown",
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
      throw err;
    }
    const slug = result.slug;

    // Store plugin assets in KV for plug-and-play serving.
    // Files under an `admin/` directory are served as plugin admin UI.
    // All other files are served as plugin static assets.
    if (files) {
      const promises: Array<Promise<void>> = [];
      for (const [name, data] of Object.entries(files)) {
        if (name.endsWith("cfpress-plugin.json")) continue;
        const normalized = name.replace(/^\/+/, "");
        const arrayBuffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
        if (normalized.startsWith("admin/")) {
          const key = `plugin-admin:${slug}/${normalized.replace(/^admin\//, "")}`;
          promises.push(c.env.KV.put(key, arrayBuffer));
        } else {
          const key = `plugin-asset:${slug}/${normalized}`;
          promises.push(c.env.KV.put(key, arrayBuffer));
        }
      }
      await Promise.all(promises);
    }

    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "plugin.upload",
      entityType: "plugin",
      entityId: slug,
      ip: requestIp(c),
    });
    return ok(c, result, 201);
  });

  app.post("/api/admin/plugins/validate", async (c) => {
    const body = (await c.req.json()) as { manifest?: unknown } & Record<string, unknown>;
    const validated = validatePlugin(body.manifest ?? body);
    return ok(c, {
      valid: true,
      slug: validated.manifest.slug,
      tablePrefix: validated.tablePrefix,
      statements: validated.statements.length,
      endpoints: validated.manifest.endpoints.length,
      shortcodes: validated.manifest.shortcodes.length,
    });
  });

  app.patch("/api/admin/plugins/:slug/status", async (c) => {
    const body = (await c.req.json()) as { status?: string };
    if (body.status !== "active" && body.status !== "disabled") {
      throw new AppError(400, "invalid_status", "Status must be active or disabled");
    }
    await run(c.env.DB, "UPDATE plugins SET status = ?, updated_at = ? WHERE slug = ?", body.status, now(), c.req.param("slug"));
    await invalidatePublishedContent(c.env);
    return ok(c, { status: body.status });
  });

  app.post("/api/admin/plugins/:slug/license", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { licenseKey?: string };
    const row = await first<{ manifest_json: string }>(c.env.DB, "SELECT manifest_json FROM plugins WHERE slug = ?", c.req.param("slug"));
    if (!row) throw new AppError(404, "not_found", "Plugin not found");
    const manifest = JSON.parse(row.manifest_json) as PluginManifest;
    const result = await verifyLicense(c.env, manifest, body.licenseKey ?? "");
    await run(
      c.env.DB,
      "UPDATE plugins SET license_status = ?, license_checked_at = ?, updated_at = ? WHERE slug = ?",
      result.status,
      now(),
      now(),
      c.req.param("slug"),
    );
    if (!result.valid) throw new AppError(402, "license_invalid", "The license could not be verified");
    return ok(c, result);
  });

  app.delete("/api/admin/plugins/:slug", async (c) => {
    requireStepUp(c);
    const slug = c.req.param("slug");
    const purge = c.req.query("purge") === "true";
    if (purge) {
      const tables = await pluginDataTables(c.env, tablePrefix(slug));
      for (const table of tables) {
        if (!table.startsWith(tablePrefix(slug))) continue;
        await c.env.DB.exec(`DROP TABLE IF EXISTS ${table}`);
      }
    }
    await run(c.env.DB, "DELETE FROM plugins WHERE slug = ?", slug);
    await invalidatePublishedContent(c.env);
    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "plugin.uninstall",
      entityType: "plugin",
      entityId: slug,
      detail: { purged: purge },
      ip: requestIp(c),
    });
    return ok(c, { deleted: true, purged: purge });
  });

  app.all("/api/plugins/:slug/*", async (c) => {
    const url = new URL(c.req.url);
    const prefix = `/api/plugins/${c.req.param("slug")}`;
    const path = url.pathname.slice(prefix.length) || "/";
    return executeEndpoint(c, c.req.param("slug"), path);
  });

  // Serve plugin admin HTML (iframe admin UI) from KV: plugin-admin:<slug>:<path>
  app.get("/_cfpress/plugin-admin/:slug/*", async (c) => {
    const slug = c.req.param("slug");
    const plugin = await getActivePlugin(c.env, slug);
    if (!plugin) throw new AppError(404, "plugin_not_found", "Plugin not found or disabled");
    const url = new URL(c.req.url);
    const prefix = `/_cfpress/plugin-admin/${slug}`;
    const assetPath = url.pathname.slice(prefix.length) || "/index.html";
    const key = `plugin-admin:${slug}${assetPath}`;
    const value = await c.env.KV.get(key, "arrayBuffer");
    if (!value) throw new AppError(404, "asset_not_found", "Plugin admin asset not found");
    const contentType = assetPath.endsWith(".css") ? "text/css"
      : assetPath.endsWith(".js") ? "application/javascript"
      : assetPath.endsWith(".html") ? "text/html"
      : assetPath.endsWith(".json") ? "application/json"
      : "application/octet-stream";
    return new Response(value as unknown as BodyInit, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        // Reinstalling or upgrading a plugin rewrites these KV entries under the
        // same URL, so they must not be cached immutably. The HTML document is
        // always revalidated; other admin assets use a short TTL so a fixed
        // plugin propagates without waiting for a versioned URL.
        "Cache-Control":
          contentType === "text/html" ? "no-cache" : "public, max-age=300",
      },
    });
  });

  // Serve plugin static assets (CSS, JS, images) from KV: plugin-asset:<slug>:<path>
  app.get("/_cfpress/plugin-assets/:slug/*", async (c) => {
    const slug = c.req.param("slug");
    const plugin = await getActivePlugin(c.env, slug);
    if (!plugin) throw new AppError(404, "plugin_not_found", "Plugin not found or disabled");
    const url = new URL(c.req.url);
    const prefix = `/_cfpress/plugin-assets/${slug}`;
    const assetPath = url.pathname.slice(prefix.length) || "/";
    const key = `plugin-asset:${slug}${assetPath}`;
    const value = await c.env.KV.get(key, "arrayBuffer");
    if (!value) throw new AppError(404, "asset_not_found", "Plugin asset not found");
    const contentType = assetPath.endsWith(".css") ? "text/css"
      : assetPath.endsWith(".js") ? "application/javascript"
      : assetPath.endsWith(".png") ? "image/png"
      : assetPath.endsWith(".jpg") || assetPath.endsWith(".jpeg") ? "image/jpeg"
      : assetPath.endsWith(".svg") ? "image/svg+xml"
      : assetPath.endsWith(".woff2") ? "font/woff2"
      : "application/octet-stream";
    return new Response(value as unknown as BodyInit, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        // Plugin assets are replaced in place when a plugin is reinstalled or
        // upgraded (same URL), so they cannot be immutable. A short TTL keeps
        // updates propagating while still absorbing repeat page views.
        "Cache-Control": "public, max-age=300",
      },
    });
  });

  app.get("/api/admin/plugins/:slug/admin-view", async (c) => {
    const plugin = await getActivePlugin(c.env, c.req.param("slug"));
    if (!plugin) throw new AppError(404, "not_found", "Plugin not found or disabled");
    return ok(c, { adminView: plugin.manifest.adminView, slug: plugin.manifest.slug });
  });
}
