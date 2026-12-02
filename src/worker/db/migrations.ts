import { migrations } from "./generated-migrations";

const migrationRuns = new WeakMap<D1Database, Promise<void>>();

async function applyMigrations(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS _cfpress_migrations (
        version TEXT PRIMARY KEY,
        applied_at INTEGER NOT NULL
      )`,
    )
    .run();

  const applied = await db
    .prepare("SELECT version FROM _cfpress_migrations")
    .all<{ version: string }>();
  const done = new Set((applied.results ?? []).map((row) => row.version));

  for (const migration of migrations) {
    if (done.has(migration.name)) continue;
    await db.exec(migration.sql);
    await db
      .prepare("INSERT OR REPLACE INTO _cfpress_migrations (version, applied_at) VALUES (?, ?)")
      .bind(migration.name, Date.now())
      .run();
  }
}

/**
 * Idempotently applies the bundled schema. The result is memoised per isolate so
 * normal requests do not pay for migration checks.
 */
export function ensureMigrations(db: D1Database): Promise<void> {
  const existing = migrationRuns.get(db);
  if (existing) return existing;
  const run = applyMigrations(db).catch((error) => {
    migrationRuns.delete(db);
    throw error;
  });
  migrationRuns.set(db, run);
  return run;
}

export async function appliedMigrations(db: D1Database): Promise<string[]> {
  try {
    const rows = await db
      .prepare("SELECT version FROM _cfpress_migrations ORDER BY version")
      .all<{ version: string }>();
    return (rows.results ?? []).map((row) => row.version);
  } catch {
    return [];
  }
}

export function bundledMigrationNames(): string[] {
  return migrations.map((migration) => migration.name);
}
