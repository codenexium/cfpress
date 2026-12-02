import type { Env } from "../env";
import type { BlogPostRow, MediaRow, PageRow } from "../../shared/types";
import { Zip, ZipPassThrough, unzipSync } from "fflate";
import { AppError } from "../lib/response";
import { all, first, getSetting, now, run } from "../db/client";
import { randomId, utf8 } from "../lib/crypto";
import { publishEverything } from "./publish";

export const BACKUP_FORMAT = "cfpress-backup";
export const BACKUP_VERSION = 1;
export const SNAPSHOT_PREFIX = "snapshot:";

const CORE_TABLES = [
  "settings",
  "users",
  "webauthn_credentials",
  "recovery_codes",
  "activity_log",
  "pages",
  "page_revisions",
  "components",
  "component_revisions",
  "blog_categories",
  "blog_tags",
  "blog_posts",
  "blog_post_tags",
  "galleries",
  "gallery_items",
  "media",
  "design_tokens",
  "api_keys",
  "plugins",
  "plugin_migrations",
  "email_logs",
  "redirects",
  "update_history",
  "backups",
  "ai_generations",
] as const;

const RESTORABLE_TABLES = new Set<string>(CORE_TABLES);

export interface BackupMediaFile {
  id: string;
  key: string;
  path: string;
  thumbnailKey: string;
  thumbnailPath: string;
  base64?: string;
  thumbnailBase64?: string;
}

export interface BackupArchive {
  format: typeof BACKUP_FORMAT;
  version: number;
  createdAt: string;
  app: { name: string; version: string };
  site: { name: string; url: string };
  data: Record<string, Array<Record<string, unknown>>>;
  pluginSchema: Record<string, string>;
  pluginData: Record<string, Array<Record<string, unknown>>>;
  mediaFiles: BackupMediaFile[];
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function safeRows(env: Env, table: string): Promise<Array<Record<string, unknown>>> {
  try {
    return await all<Record<string, unknown>>(env.DB, `SELECT * FROM ${table}`);
  } catch {
    return [];
  }
}

export async function exportBackup(
  env: Env,
  options: { includeMedia?: boolean } = {},
): Promise<BackupArchive> {
  const data: BackupArchive["data"] = {};
  for (const table of CORE_TABLES) {
    data[table] = await safeRows(env, table);
  }

  const pluginTables = await all<{ name: string; sql: string }>(
    env.DB,
    "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name LIKE 'plg_%' ORDER BY name",
  );
  const pluginSchema: Record<string, string> = {};
  const pluginData: Record<string, Array<Record<string, unknown>>> = {};
  for (const table of pluginTables) {
    if (!/^plg_[a-z0-9_]+$/.test(table.name)) continue;
    if (table.sql) pluginSchema[table.name] = table.sql;
    pluginData[table.name] = await safeRows(env, table.name);
  }

  const mediaRows = await all<MediaRow>(env.DB, "SELECT * FROM media ORDER BY created_at");
  const mediaFiles: BackupMediaFile[] = [];
  for (const media of mediaRows) {
    const entry: BackupMediaFile = {
      id: media.id,
      key: media.kv_key,
      path: `media/${media.id}`,
      thumbnailKey: media.thumbnail_kv_key || "",
      thumbnailPath: media.thumbnail_kv_key ? `media/${media.id}.thumb` : "",
    };
    if (options.includeMedia) {
      const bytes = await env.KV.get(media.kv_key, "arrayBuffer");
      if (bytes) entry.base64 = toBase64(new Uint8Array(bytes));
      if (media.thumbnail_kv_key && media.thumbnail_kv_key !== media.kv_key) {
        const thumb = await env.KV.get(media.thumbnail_kv_key, "arrayBuffer");
        if (thumb) entry.thumbnailBase64 = toBase64(new Uint8Array(thumb));
      }
    }
    mediaFiles.push(entry);
  }

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    app: { name: "CFPress", version: env.CFPRESS_VERSION ?? "0.1.0" },
    site: {
      name: await getSetting<string>(env, "site_name", "CFPress"),
      url: await getSetting<string>(env, "site_url", ""),
    },
    data,
    pluginSchema,
    pluginData,
    mediaFiles,
  };
}

function zipStream(build: (zip: Zip) => Promise<void>): ReadableStream<Uint8Array> {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value;
    },
  });
  const zip = new Zip((error, chunk, final) => {
    if (error) {
      controller.error(error);
      return;
    }
    controller.enqueue(chunk);
    if (final) controller.close();
  });
  build(zip).catch((error: unknown) => controller.error(error));
  return stream;
}

export function backupZipStream(env: Env, archive: BackupArchive): ReadableStream<Uint8Array> {
  return zipStream(async (zip) => {
    const payload = {
      ...archive,
      mediaFiles: archive.mediaFiles.map((file): BackupMediaFile => ({
        id: file.id,
        key: file.key,
        path: file.path,
        thumbnailKey: file.thumbnailKey,
        thumbnailPath: file.thumbnailPath,
      })),
    };
    const index = new ZipPassThrough("backup.json");
    zip.add(index);
    index.push(utf8(JSON.stringify(payload, null, 2)), true);

    for (const file of archive.mediaFiles) {
      const bytes = await env.KV.get(file.key, "arrayBuffer");
      if (bytes) {
        const entry = new ZipPassThrough(file.path);
        zip.add(entry);
        entry.push(new Uint8Array(bytes), true);
      }
      if (file.thumbnailKey && file.thumbnailPath) {
        const thumb = await env.KV.get(file.thumbnailKey, "arrayBuffer");
        if (thumb) {
          const entry = new ZipPassThrough(file.thumbnailPath);
          zip.add(entry);
          entry.push(new Uint8Array(thumb), true);
        }
      }
    }
    zip.end();
  });
}

export async function createSnapshot(env: Env, label: string): Promise<{ id: string; key: string }> {
  const archive = await exportBackup(env, { includeMedia: false });
  const id = randomId("snap");
  const key = `${SNAPSHOT_PREFIX}${id}`;
  const payload = JSON.stringify(archive);
  await env.KV.put(key, payload, {
    expirationTtl: 60 * 60 * 24 * 30,
    metadata: { label, version: env.CFPRESS_VERSION ?? "0.1.0", createdAt: Date.now() },
  });
  await run(
    env.DB,
    "INSERT INTO backups (id, kind, status, size_bytes, metadata, created_at) VALUES (?, 'snapshot', 'complete', ?, ?, ?)",
    id,
    payload.length,
    JSON.stringify({ label, key }),
    now(),
  );
  return { id, key };
}

export async function loadSnapshot(env: Env, id: string): Promise<BackupArchive> {
  const raw = await env.KV.get(`${SNAPSHOT_PREFIX}${id}`);
  if (!raw) throw new AppError(404, "snapshot_not_found", "That snapshot does not exist or has expired");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AppError(422, "snapshot_invalid", "The snapshot is not valid JSON");
  }
  return validateArchive(parsed);
}

export function validateArchive(input: unknown): BackupArchive {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new AppError(400, "invalid_backup", "The backup must be a JSON object");
  }
  const archive = input as Partial<BackupArchive>;
  if (archive.format !== BACKUP_FORMAT) {
    throw new AppError(400, "invalid_backup", `The backup format must be ${BACKUP_FORMAT}`);
  }
  if (typeof archive.version !== "number" || archive.version > BACKUP_VERSION) {
    throw new AppError(400, "unsupported_backup", "This backup was created by a newer CFPress version");
  }
  if (!archive.data || typeof archive.data !== "object") {
    throw new AppError(400, "invalid_backup", "The backup does not contain any data");
  }
  return {
    format: BACKUP_FORMAT,
    version: archive.version,
    createdAt: typeof archive.createdAt === "string" ? archive.createdAt : new Date().toISOString(),
    app: archive.app ?? { name: "CFPress", version: "0.1.0" },
    site: archive.site ?? { name: "CFPress", url: "" },
    data: archive.data,
    pluginSchema: archive.pluginSchema ?? {},
    pluginData: archive.pluginData ?? {},
    mediaFiles: Array.isArray(archive.mediaFiles) ? archive.mediaFiles : [],
  };
}

function isValidTable(table: string): boolean {
  return RESTORABLE_TABLES.has(table);
}

function normalizeRow(row: Record<string, unknown>): { columns: string[]; values: unknown[] } {
  const columns: string[] = [];
  const values: unknown[] = [];
  for (const [column, value] of Object.entries(row)) {
    if (!/^[a-z_][a-z0-9_]*$/.test(column)) continue;
    columns.push(column);
    if (value === undefined || value === null) {
      values.push(null);
    } else if (typeof value === "object") {
      values.push(JSON.stringify(value));
    } else if (typeof value === "boolean") {
      values.push(value ? 1 : 0);
    } else {
      values.push(value);
    }
  }
  return { columns, values };
}

async function insertRows(
  env: Env,
  table: string,
  rows: Array<Record<string, unknown>>,
): Promise<number> {
  let inserted = 0;
  for (let offset = 0; offset < rows.length; offset += 50) {
    const slice = rows.slice(offset, offset + 50);
    const statements: D1PreparedStatement[] = [];
    for (const row of slice) {
      const { columns, values } = normalizeRow(row);
      if (!columns.length) continue;
      const placeholders = columns.map(() => "?").join(", ");
      statements.push(
        env.DB.prepare(
          `INSERT OR REPLACE INTO ${table} (${columns.map((column) => `"${column}"`).join(", ")}) VALUES (${placeholders})`,
        ).bind(...values),
      );
    }
    if (!statements.length) continue;
    await env.DB.batch(statements);
    inserted += statements.length;
  }
  return inserted;
}

export interface RestoreResult {
  tables: number;
  rows: number;
  media: number;
  published: { pages: number; posts: number };
}

export async function restoreArchive(
  env: Env,
  input: unknown,
  options: { overwrite: boolean; files?: Record<string, Uint8Array>; origin: string },
): Promise<RestoreResult> {
  const archive = validateArchive(input);
  let tables = 0;
  let rows = 0;

  if (options.overwrite) {
    for (const table of CORE_TABLES) {
      await run(env.DB, `DELETE FROM ${table}`);
    }
  }

  for (const [table, records] of Object.entries(archive.data)) {
    if (!isValidTable(table) || !Array.isArray(records)) continue;
    tables += 1;
    rows += await insertRows(env, table, records);
  }

  for (const [table, schema] of Object.entries(archive.pluginSchema)) {
    if (!/^plg_[a-z0-9_]+$/.test(table) || typeof schema !== "string") continue;
    if (!/^CREATE\s+TABLE/i.test(schema.trim())) continue;
    await env.DB.exec(schema);
    tables += 1;
  }
  for (const [table, records] of Object.entries(archive.pluginData)) {
    if (!/^plg_[a-z0-9_]+$/.test(table) || !Array.isArray(records)) continue;
    rows += await insertRows(env, table, records);
  }

  let media = 0;
  for (const file of archive.mediaFiles) {
    if (!file || typeof file.key !== "string") continue;
    const bytes = options.files?.[file.path];
    if (bytes) {
      await env.KV.put(file.key, bytes);
      media += 1;
    } else if (typeof file.base64 === "string" && file.base64) {
      await env.KV.put(file.key, fromBase64(file.base64));
      media += 1;
    }
    if (file.thumbnailKey && file.thumbnailPath) {
      const thumb = options.files?.[file.thumbnailPath];
      if (thumb) {
        await env.KV.put(file.thumbnailKey, thumb);
        media += 1;
      } else if (typeof file.thumbnailBase64 === "string" && file.thumbnailBase64) {
        await env.KV.put(file.thumbnailKey, fromBase64(file.thumbnailBase64));
        media += 1;
      }
    }
  }

  const published = await publishEverything(env, options.origin);
  return { tables, rows, media, published };
}

export function unzipBackup(bytes: Uint8Array): { archive: unknown; files: Record<string, Uint8Array> } {
  const files = unzipSync(bytes);
  const index = Object.entries(files).find(([name]) => name.endsWith("backup.json"));
  if (!index) throw new AppError(400, "invalid_backup", "The ZIP does not contain backup.json");
  let archive: unknown;
  try {
    archive = JSON.parse(new TextDecoder().decode(index[1]));
  } catch {
    throw new AppError(400, "invalid_backup", "backup.json is not valid JSON");
  }
  const media: Record<string, Uint8Array> = {};
  for (const [name, data] of Object.entries(files)) {
    if (name.startsWith("media/")) media[name] = data;
  }
  return { archive, files: media };
}

export interface BackupListItem {
  id: string;
  kind: string;
  status: string;
  sizeBytes: number;
  createdAt: string;
  metadata: Record<string, unknown>;
}

export async function listBackups(env: Env): Promise<BackupListItem[]> {
  const rows = await all<{
    id: string;
    kind: string;
    status: string;
    size_bytes: number;
    metadata: string;
    created_at: number;
  }>(env.DB, "SELECT * FROM backups ORDER BY created_at DESC LIMIT 50");
  return rows.map((row) => {
    let metadata: Record<string, unknown> = {};
    try {
      metadata = JSON.parse(row.metadata) as Record<string, unknown>;
    } catch {
      metadata = {};
    }
    return {
      id: row.id,
      kind: row.kind,
      status: row.status,
      sizeBytes: row.size_bytes,
      createdAt: new Date(row.created_at).toISOString(),
      metadata,
    };
  });
}

export interface BackupStats {
  pages: number;
  posts: number;
  components: number;
  media: number;
  plugins: number;
  users: number;
}

export async function backupStats(env: Env): Promise<BackupStats> {
  const [pages, posts, components, media, plugins, users] = await Promise.all([
    first<{ count: number }>(env.DB, "SELECT COUNT(*) AS count FROM pages"),
    first<{ count: number }>(env.DB, "SELECT COUNT(*) AS count FROM blog_posts"),
    first<{ count: number }>(env.DB, "SELECT COUNT(*) AS count FROM components"),
    first<{ count: number }>(env.DB, "SELECT COUNT(*) AS count FROM media"),
    first<{ count: number }>(env.DB, "SELECT COUNT(*) AS count FROM plugins"),
    first<{ count: number }>(env.DB, "SELECT COUNT(*) AS count FROM users"),
  ]);
  return {
    pages: pages?.count ?? 0,
    posts: posts?.count ?? 0,
    components: components?.count ?? 0,
    media: media?.count ?? 0,
    plugins: plugins?.count ?? 0,
    users: users?.count ?? 0,
  };
}

export function siteFromArchive(archive: BackupArchive): { name: string; url: string } {
  return archive.site;
}

export function publishedRows(archive: BackupArchive): { pages: PageRow[]; posts: BlogPostRow[] } {
  const pages = (archive.data.pages ?? []) as unknown as PageRow[];
  const posts = (archive.data.blog_posts ?? []) as unknown as BlogPostRow[];
  return {
    pages: pages.filter((page) => page.status === "published"),
    posts: posts.filter((post) => post.status === "published"),
  };
}
