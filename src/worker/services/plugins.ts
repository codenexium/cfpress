import type { Env } from "../env";
import type { PluginManifest } from "../../shared/schemas";
import { pluginManifestSchema } from "../../shared/schemas";
import { LICENSE_VERIFY_PATH, PLUGIN_TABLE_PREFIX } from "../../shared/constants";
import { AppError } from "../lib/response";
import { all, first, now, run } from "../db/client";
import { randomId } from "../lib/crypto";
import { siteUrl } from "./settings";
import { decryptSecret } from "../lib/crypto";
import { invalidatePublishedContent } from "./publish";

const FORBIDDEN_SQL = /\b(?:DROP|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|TRIGGER|VIEW|WITH|INSERT|UPDATE|DELETE|REPLACE|SELECT)\b/i;
const ALLOWED_STATEMENT = /^(?:CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+IF\s+NOT\s+EXISTS|ALTER\s+TABLE\s+\S+\s+ADD\s+COLUMN)\b/i;
const IDENTIFIER = /^[a-z][a-z0-9_]*$/;

function tablePrefixFor(slug: string): string {
  return `${PLUGIN_TABLE_PREFIX}${slug.replace(/-/g, "_")}_`;
}

export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index];
    const next = sql[index + 1];
    if (quote) {
      current += char;
      if (char === quote) {
        if (next === quote) {
          current += next;
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      continue;
    }
    // Strip -- line comments outside of strings
    if (char === "-" && next === "-") {
      while (index < sql.length && sql[index] !== "\n" && sql[index] !== "\r") {
        index += 1;
      }
      continue;
    }
    // Strip /* */ block comments outside of strings
    if (char === "/" && next === "*") {
      index += 2;
      while (index + 1 < sql.length && !(sql[index] === "*" && sql[index + 1] === "/")) {
        index += 1;
      }
      index += 2;
      continue;
    }
    if (char === ";") {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = "";
      continue;
    }
    current += char;
  }
  const trimmed = current.trim();
  if (trimmed) statements.push(trimmed);
  return statements;
}

export interface ValidatedPlugin {
  manifest: PluginManifest;
  tablePrefix: string;
  statements: string[];
}

export function validatePlugin(manifestInput: unknown): ValidatedPlugin {
  const manifest = pluginManifestSchema.parse(manifestInput);
  const tablePrefix = tablePrefixFor(manifest.slug);
  const statements = splitSqlStatements(manifest.schemaSql);

  for (const statement of statements) {
    if (!ALLOWED_STATEMENT.test(statement)) {
      throw new AppError(400, "plugin_sql_rejected", `Plugin SQL uses a disallowed statement: ${statement.slice(0, 120)}`);
    }
    if (FORBIDDEN_SQL.test(statement.replace(/'(?:''|[^'])*'/g, "''"))) {
      throw new AppError(400, "plugin_sql_rejected", "Plugin SQL may only create or alter tables and indexes");
    }
    const withoutStrings = statement.replace(/'(?:''|[^'])*'/g, "''");
    // Only TABLE names need the plugin prefix. INDEX names are metadata (the ON table is checked separately);
    // COLUMN names belong to a prefixed table.
    const identifiers = [...withoutStrings.matchAll(/\bTABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)/gi)].map((match) => match[1] ?? "");
    for (const identifier of identifiers) {
      if (!identifier.startsWith(tablePrefix)) {
        throw new AppError(400, "plugin_sql_prefix", `Plugin tables must start with ${tablePrefix}`);
      }
    }
    if (/\bCREATE\s+INDEX\b/i.test(statement)) {
      const onMatch = /\bON\s+([a-zA-Z0-9_]+)/i.exec(statement);
      if (onMatch?.[1] && !onMatch[1].startsWith(tablePrefix)) {
        throw new AppError(400, "plugin_sql_prefix", `Plugin indexes must target ${tablePrefix} tables`);
      }
    }
    if (/\bALTER\s+TABLE\b/i.test(statement)) {
      const tableMatch = /\bALTER\s+TABLE\s+([a-zA-Z0-9_]+)/i.exec(statement);
      if (tableMatch?.[1] && !tableMatch[1].startsWith(tablePrefix)) {
        throw new AppError(400, "plugin_sql_prefix", `Plugin tables must start with ${tablePrefix}`);
      }
    }
  }

  for (const endpoint of manifest.endpoints) {
    // AI runs on the site owner's provider account, so plugin endpoints that
    // call a model must be admin-only. This keeps a plugin from silently
    // turning the configured provider into a public, billable proxy.
    if (endpoint.handler.type === "ai" && endpoint.auth !== "admin") {
      throw new AppError(400, "plugin_ai_auth", 'AI endpoints must declare auth: "admin"');
    }
    // Writing primary keys or timestamps is only for admin-driven imports and
    // restores; a public endpoint must never control row identity or ordering.
    if (endpoint.handler.type === "d1" && endpoint.handler.allowSystemColumns && endpoint.auth !== "admin") {
      throw new AppError(400, "plugin_system_columns_auth", 'D1 endpoints with allowSystemColumns must declare auth: "admin"');
    }
    if (endpoint.handler.type === "d1") {
      if (!IDENTIFIER.test(endpoint.handler.table) || !endpoint.handler.table.startsWith(tablePrefix)) {
        throw new AppError(400, "plugin_sql_prefix", `D1 endpoint table must start with ${tablePrefix}`);
      }
      for (const column of [...endpoint.handler.columns, ...endpoint.handler.fields, ...Object.keys(endpoint.handler.where), ...Object.keys(endpoint.handler.values)]) {
        if (!IDENTIFIER.test(column)) throw new AppError(400, "plugin_sql_rejected", `Invalid plugin column: ${column}`);
      }
      for (const column of [...endpoint.handler.searchColumns, ...endpoint.handler.sortableColumns]) {
        if (!IDENTIFIER.test(column)) throw new AppError(400, "plugin_sql_rejected", `Invalid plugin column: ${column}`);
      }
      if (endpoint.handler.orderBy && !/^[a-z][a-z0-9_]*(?:\s+(?:ASC|DESC))?$/i.test(endpoint.handler.orderBy)) {
        throw new AppError(400, "plugin_sql_rejected", "Invalid plugin orderBy");
      }
      const pruneColumn = endpoint.handler.pruneColumn ?? "";
      const pruneAfterDays = endpoint.handler.pruneAfterDays ?? 0;
      if (pruneColumn && !IDENTIFIER.test(pruneColumn)) {
        throw new AppError(400, "plugin_sql_rejected", `Invalid plugin prune column: ${pruneColumn}`);
      }
      if (pruneAfterDays > 0 && !pruneColumn) {
        throw new AppError(400, "plugin_sql_rejected", "pruneAfterDays requires pruneColumn");
      }
      if (pruneColumn && pruneAfterDays < 1) {
        throw new AppError(400, "plugin_sql_rejected", "pruneColumn requires pruneAfterDays");
      }
    }
  }

  return { manifest, tablePrefix, statements };
}

export async function verifyLicense(
  env: Env,
  manifest: PluginManifest,
  licenseKey: string,
): Promise<{ status: string; valid: boolean }> {
  const effectiveKey = licenseKey || manifest.licenseKey || "";
  if (!effectiveKey) return { status: "not-required", valid: true };
  const base = (env.MARKETPLACE_BASE_URL ?? "https://codenexium.com").replace(/\/$/, "");
  try {
    const response = await fetch(`${base}${LICENSE_VERIFY_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": `CFPress/${env.CFPRESS_VERSION ?? "0.1.0"}` },
      body: JSON.stringify({
        slug: manifest.slug,
        version: manifest.version,
        licenseKey: effectiveKey,
        siteUrl: await siteUrl(env),
      }),
    });
    const data = (await response.json().catch(() => ({}))) as { valid?: boolean; status?: string; message?: string };
    if (!response.ok || data.valid !== true) {
      return { status: data.status ?? "invalid", valid: false };
    }
    return { status: data.status ?? "active", valid: true };
  } catch {
    return { status: "unreachable", valid: false };
  }
}

export async function installPlugin(
  env: Env,
  input: unknown,
  options: { licenseKey?: string; source?: string } = {},
): Promise<{ id: string; slug: string; version: string; licenseStatus: string }> {
  const validated = validatePlugin(input);
  const manifest = validated.manifest;
  const license = await verifyLicense(env, manifest, options.licenseKey ?? "");
  if (!license.valid) {
    throw new AppError(402, "license_required", "The marketplace license could not be verified");
  }

  const existing = await first<{ id: string; version: string }>(env.DB, "SELECT id, version FROM plugins WHERE slug = ?", manifest.slug);
  const id = existing?.id ?? randomId("plg");
  const timestamp = now();

  if (!existing || existing.version !== manifest.version) {
    for (const statement of validated.statements) {
      // D1's `exec()` splits its input on newlines, so a multi-line CREATE
      // TABLE would be sent line-by-line and fail with "incomplete input".
      // Each statement is a single SQL statement, so run it as a prepared
      // statement instead.
      await env.DB.prepare(statement).run();
    }
    await run(
      env.DB,
      "INSERT OR REPLACE INTO plugin_migrations (id, plugin_slug, version, applied_at) VALUES (?, ?, ?, ?)",
      randomId("pmg"),
      manifest.slug,
      manifest.version,
      timestamp,
    );
  }

  await run(
    env.DB,
    `INSERT INTO plugins (id, slug, name, version, author, description, manifest_json, status, license_status, license_checked_at, installed_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)
     ON CONFLICT(slug) DO UPDATE SET name=excluded.name, version=excluded.version, author=excluded.author,
       description=excluded.description, manifest_json=excluded.manifest_json, license_status=excluded.license_status,
       license_checked_at=excluded.license_checked_at, updated_at=excluded.updated_at`,
    id,
    manifest.slug,
    manifest.name,
    manifest.version,
    manifest.author,
    manifest.description,
    JSON.stringify(manifest),
    license.status,
    timestamp,
    existing ? timestamp : timestamp,
    timestamp,
  );

  // Plugin shortcodes are compiled into published pages, so a new or upgraded
  // manifest must invalidate the compiled page cache.
  await invalidatePublishedContent(env);

  return { id, slug: manifest.slug, version: manifest.version, licenseStatus: license.status };
}

export async function getActivePlugin(env: Env, slug: string): Promise<{ id: string; manifest: PluginManifest } | null> {
  const row = await first<{ id: string; manifest_json: string }>(
    env.DB,
    "SELECT id, manifest_json FROM plugins WHERE slug = ? AND status = 'active'",
    slug,
  );
  if (!row) return null;
  try {
    const manifest = pluginManifestSchema.parse(JSON.parse(row.manifest_json));
    return { id: row.id, manifest };
  } catch {
    return null;
  }
}

export function endpointPath(path: string): string {
  return path.startsWith("/") ? path : `/${path}`;
}

export async function pluginSettings(env: Env, slug: string): Promise<Record<string, unknown>> {
  const row = await first<{ manifest_json: string }>(env.DB, "SELECT manifest_json FROM plugins WHERE slug = ?", slug);
  if (!row) return {};
  try {
    const manifest = JSON.parse(row.manifest_json) as { settings?: Record<string, unknown> };
    return manifest.settings ?? {};
  } catch {
    return {};
  }
}

export async function pluginTurnstileSecret(env: Env, slug: string): Promise<string> {
  const settings = await pluginSettings(env, slug);
  const raw = typeof settings.turnstileSecret === "string" ? settings.turnstileSecret : "";
  if (!raw) return "";
  try {
    return await decryptSecret(env, raw);
  } catch {
    return raw;
  }
}

export async function pluginDataTables(env: Env, prefix: string): Promise<string[]> {
  const rows = await all<{ name: string }>(
    env.DB,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ? ORDER BY name",
    `${prefix}%`,
  );
  return rows.map((row) => row.name);
}
