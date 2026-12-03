import { migrations } from "./generated-migrations";

const migrationRuns = new WeakMap<D1Database, Promise<void>>();

function stripSqlComments(sql: string): string {
  return sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--") && line.trim() !== "")
    .join("\n");
}

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let inSingleQuote = false;
  let inDoubleQuote = false;
  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    if (char === "'" && !inDoubleQuote) inSingleQuote = !inSingleQuote;
    else if (char === '"' && !inSingleQuote) inDoubleQuote = !inDoubleQuote;
    else if (char === ";" && !inSingleQuote && !inDoubleQuote) {
      statements.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) statements.push(current.trim());
  return statements.filter((s) => s.length > 0);
}

const ALREADY_EXISTS = /duplicate column name|already exists|duplicate index|there is already an index/i;

function isBenignMigrationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return ALREADY_EXISTS.test(message);
}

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
    const cleanSql = stripSqlComments(migration.sql);
    const statements = splitSqlStatements(cleanSql);
    for (const stmt of statements) {
      try {
        await db.prepare(stmt).run();
      } catch (error) {
        if (!isBenignMigrationError(error)) throw error;
      }
    }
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
  // WeakMap requires object keys; guard against edge cases (e.g. test doubles)
  const isObj = (typeof db === "object" && db !== null);
  if (isObj) {
    const existing = migrationRuns.get(db);
    if (existing) return existing;
  }
  const run = applyMigrations(db).catch((error) => {
    if (isObj) migrationRuns.delete(db);
    throw error;
  });
  if (isObj) migrationRuns.set(db, run);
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
