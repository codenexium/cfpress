import type { Hono } from "hono";
import type { AppEnv } from "../env";
import { z } from "zod";
import { AppError, ok } from "../lib/response";
import { all, logActivity, now, run } from "../db/client";
import { requestIp, assertScope, requireStepUp } from "../services/auth";
import {
  backupStats,
  backupZipStream,
  createSnapshot,
  exportBackup,
  listBackups,
  loadSnapshot,
  restoreArchive,
  unzipBackup,
} from "../services/backup";
import { SNAPSHOT_PREFIX } from "../services/backup";

const snapshotSchema = z.object({ label: z.string().max(200).default("manual") });

function requestOrigin(c: Parameters<typeof ok>[0]): string {
  return new URL(c.req.url).origin;
}

function downloadHeaders(filename: string): Record<string, string> {
  return {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
}

export function registerBackupRoutes(app: Hono<AppEnv>): void {
  app.get("/api/admin/backup", async (c) => {
    assertScope(c, "backup:read");
    const [stats, items] = await Promise.all([backupStats(c.env), listBackups(c.env)]);
    return ok(c, { stats, backups: items });
  });

  app.get("/api/admin/backup/export", async (c) => {
    assertScope(c, "backup:read");
    const format = c.req.query("format") === "zip" ? "zip" : "json";
    const withMedia = c.req.query("media") !== "false";
    const archive = await exportBackup(c.env, { includeMedia: format === "json" && withMedia });

    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "backup.export",
      entityType: "backup",
      entityId: format,
      detail: { format, media: format === "zip" ? true : withMedia },
      ip: requestIp(c),
    });

    if (format === "zip") {
      return new Response(backupZipStream(c.env, archive), {
        status: 200,
        headers: downloadHeaders(`cfpress-backup-${new Date().toISOString().slice(0, 10)}.zip`),
      });
    }

    const payload = JSON.stringify(archive, null, 2);
    return new Response(payload, {
      status: 200,
      headers: {
        ...downloadHeaders(`cfpress-backup-${new Date().toISOString().slice(0, 10)}.cfpress-backup.json`),
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  });

  app.get("/api/admin/backup/snapshots", async (c) => {
    assertScope(c, "backup:read");
    return ok(c, { backups: await listBackups(c.env) });
  });

  app.post("/api/admin/backup/snapshot", async (c) => {
    assertScope(c, "backup:write");
    const body = snapshotSchema.parse(await c.req.json().catch(() => ({})));
    const snapshot = await createSnapshot(c.env, body.label);
    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "backup.snapshot",
      entityType: "backup",
      entityId: snapshot.id,
      detail: { label: body.label },
      ip: requestIp(c),
    });
    return ok(c, snapshot, 201);
  });

  app.post("/api/admin/backup/restore", async (c) => {
    assertScope(c, "backup:write");
    requireStepUp(c);
    const overwrite = c.req.query("overwrite") !== "false";
    const contentType = c.req.header("content-type") ?? "";
    let archive: unknown;
    let files: Record<string, Uint8Array> | undefined;

    if (contentType.includes("application/zip") || contentType.includes("multipart/form-data")) {
      let bytes: Uint8Array;
      if (contentType.includes("multipart/form-data")) {
        const form = await c.req.formData();
        const entry = form.get("file");
        if (!(entry instanceof File)) throw new AppError(400, "invalid_backup", "Upload a .zip or .json backup file");
        bytes = new Uint8Array(await entry.arrayBuffer());
      } else {
        bytes = new Uint8Array(await c.req.arrayBuffer());
      }
      if (bytes.byteLength > 100 * 1024 * 1024) throw new AppError(413, "too_large", "Backup files must be under 100 MB");
      const unzipped = unzipBackup(bytes);
      archive = unzipped.archive;
      files = unzipped.files;
    } else {
      archive = await c.req.json();
    }

    const result = await restoreArchive(c.env, archive, {
      overwrite,
      ...(files ? { files } : {}),
      origin: requestOrigin(c),
    });

    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "backup.restore",
      entityType: "backup",
      entityId: String(now()),
      detail: { overwrite, ...result },
      ip: requestIp(c),
    });
    return ok(c, result);
  });

  app.post("/api/admin/backup/restore-snapshot/:id", async (c) => {
    assertScope(c, "backup:write");
    requireStepUp(c);
    const archive = await loadSnapshot(c.env, c.req.param("id"));
    const result = await restoreArchive(c.env, archive, { overwrite: true, origin: requestOrigin(c) });
    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "backup.restore_snapshot",
      entityType: "backup",
      entityId: c.req.param("id"),
      detail: result,
      ip: requestIp(c),
    });
    return ok(c, result);
  });

  app.delete("/api/admin/backup/snapshot/:id", async (c) => {
    assertScope(c, "backup:write");
    const id = c.req.param("id");
    await c.env.KV.delete(`${SNAPSHOT_PREFIX}${id}`);
    await run(c.env.DB, "DELETE FROM backups WHERE id = ? AND kind = 'snapshot'", id);
    return ok(c, { deleted: true });
  });

  app.get("/api/admin/backup/media", async (c) => {
    assertScope(c, "backup:read");
    const rows = await all<{ id: string; slug: string; size_bytes: number; mime_type: string }>(
      c.env.DB,
      "SELECT id, slug, size_bytes, mime_type FROM media ORDER BY created_at DESC",
    );
    return ok(c, { items: rows });
  });
}
