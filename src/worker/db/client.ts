import type { Env } from "../env";
import { randomId } from "../lib/crypto";

export const now = (): number => Date.now();

export async function first<T>(
  db: D1Database,
  sql: string,
  ...bindings: unknown[]
): Promise<T | null> {
  return db.prepare(sql).bind(...bindings).first<T>();
}

export async function all<T>(db: D1Database, sql: string, ...bindings: unknown[]): Promise<T[]> {
  const result = await db.prepare(sql).bind(...bindings).all<T>();
  return result.results ?? [];
}

export async function run(
  db: D1Database,
  sql: string,
  ...bindings: unknown[]
): Promise<D1Result> {
  return db.prepare(sql).bind(...bindings).run();
}

export async function getSetting<T>(env: Env, key: string, fallback: T): Promise<T> {
  const row = await first<{ value: string }>(env.DB, "SELECT value FROM settings WHERE key = ?", key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export async function getSettingString(env: Env, key: string, fallback = ""): Promise<string> {
  return getSetting<string>(env, key, fallback);
}

export async function setSetting(env: Env, key: string, value: unknown): Promise<void> {
  await run(
    env.DB,
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    key,
    JSON.stringify(value),
    now(),
  );
}

export async function getSettings(env: Env): Promise<Record<string, unknown>> {
  const rows = await all<{ key: string; value: string }>(env.DB, "SELECT key, value FROM settings");
  const settings: Record<string, unknown> = {};
  for (const row of rows) {
    try {
      settings[row.key] = JSON.parse(row.value);
    } catch {
      settings[row.key] = row.value;
    }
  }
  return settings;
}

export async function logActivity(
  env: Env,
  input: {
    actorId?: string | null;
    actorEmail?: string;
    action: string;
    entityType?: string;
    entityId?: string;
    detail?: unknown;
    ip?: string;
  },
): Promise<void> {
  await run(
    env.DB,
    `INSERT INTO activity_log
      (id, actor_id, actor_email, action, entity_type, entity_id, detail, ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    randomId("act"),
    input.actorId ?? null,
    input.actorEmail ?? "system",
    input.action,
    input.entityType ?? "",
    input.entityId ?? "",
    JSON.stringify(input.detail ?? {}),
    input.ip ?? "",
    now(),
  );
}
