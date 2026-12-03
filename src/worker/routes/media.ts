import type { Hono } from "hono";
import type { AppEnv } from "../env";
import { mediaMetadataSchema, mediaUploadSchema, paginationSchema } from "../../shared/schemas";
import { MAX_MEDIA_BYTES, MEDIA_PREFIX } from "../../shared/constants";
import type { MediaRow } from "../../shared/types";
import { all, first, logActivity, now, run } from "../db/client";
import { base64UrlDecode, randomId } from "../lib/crypto";
import { AppError, ok } from "../lib/response";
import { requestIp } from "../services/auth";

function dataUrlToBytes(dataUrl: string): { bytes: Uint8Array; mime: string } {
  const match = /^data:(image\/(?:webp|png|jpeg));base64,(.+)$/i.exec(dataUrl);
  if (!match?.[1] || !match[2]) throw new AppError(400, "invalid_image", "Invalid image data");
  let bytes: Uint8Array;
  try {
    bytes = base64UrlDecode(match[2]);
  } catch {
    // Fallback: standard base64 (canvas.toDataURL emits standard +/ alphabet)
    const binary = atob(match[2]);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  }
  if (bytes.byteLength > MAX_MEDIA_BYTES) throw new AppError(413, "too_large", "Image exceeds the 20 MB limit");
  return { bytes, mime: match[1] };
}

function sniffMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 12) {
    const riff = String.fromCharCode(...bytes.slice(0, 4));
    const webp = String.fromCharCode(...bytes.slice(8, 12));
    if (riff === "RIFF" && webp === "WEBP") return "image/webp";
  }
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  return null;
}

async function serveMedia(c: import("hono").Context<AppEnv>, thumbnail: boolean): Promise<Response> {
  const raw = c.req.param("slug") ?? "";
  const slug = raw.replace(/\.webp$/i, "");
  const media = await first<MediaRow>(c.env.DB, "SELECT * FROM media WHERE slug = ?", slug);
  if (!media) return c.body("Not found", 404, { "Content-Type": "text/plain" });
  const key = thumbnail && media.thumbnail_kv_key ? media.thumbnail_kv_key : media.kv_key;

  const cache = caches.default;
  const cacheKey = new Request(c.req.url, { method: "GET" });
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  const bytes = await c.env.KV.get(key, "arrayBuffer");
  if (!bytes) return c.body("Not found", 404, { "Content-Type": "text/plain" });
  const response = new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": media.mime_type,
      "Cache-Control": "public, max-age=31536000, immutable",
      ETag: `"${media.id}${thumbnail ? "-thumb" : ""}"`,
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `inline; filename="${media.slug}.webp"`,
    },
  });
  c.executionCtx.waitUntil(cache.put(cacheKey, response.clone()));
  return response;
}

export function registerMediaRoutes(app: Hono<AppEnv>): void {
  app.get("/media/:slug/thumb.webp", (c) => serveMedia(c, true));
  app.get("/media/:slug", (c) => serveMedia(c, false));

  app.get("/api/admin/media", async (c) => {
    const query = paginationSchema.parse(c.req.query());
    const like = `%${query.q}%`;
    const where = query.q ? "WHERE filename LIKE ? OR alt_text LIKE ? OR slug LIKE ?" : "";
    const bindings = query.q ? [like, like, like] : [];
    const count = await first<{ count: number }>(c.env.DB, `SELECT COUNT(*) AS count FROM media ${where}`, ...bindings);
    const items = await all<MediaRow>(
      c.env.DB,
      `SELECT * FROM media ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      ...bindings,
      query.perPage,
      (query.page - 1) * query.perPage,
    );
    const total = count?.count ?? 0;
    return ok(c, {
      items: items.map((item) => ({
        ...item,
        url: `/media/${item.slug}.webp`,
        thumbnailUrl: `/media/${item.slug}/thumb.webp`,
      })),
      page: query.page,
      perPage: query.perPage,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.perPage)),
    });
  });

  app.post("/api/admin/media", async (c) => {
    const body = mediaUploadSchema.parse(await c.req.json());
    const full = dataUrlToBytes(body.dataUrl);
    const actualMime = sniffMime(full.bytes);
    if (!actualMime) throw new AppError(400, "invalid_image", "The uploaded file is not a valid WebP, PNG, or JPEG");
    const thumb = body.thumbnailDataUrl ? dataUrlToBytes(body.thumbnailDataUrl) : null;
    const id = randomId("med");
    const kvKey = `${MEDIA_PREFIX}${id}`;
    const thumbKey = thumb ? `${MEDIA_PREFIX}${id}:thumb` : "";
    const timestamp = now();

    try {
      await c.env.KV.put(kvKey, full.bytes, { metadata: { slug: body.slug, mime: actualMime } });
      if (thumb && thumbKey) await c.env.KV.put(thumbKey, thumb.bytes, { metadata: { slug: body.slug, mime: sniffMime(thumb.bytes) ?? actualMime } });
    } catch (error) {
      await c.env.KV.delete(kvKey).catch(() => undefined);
      if (thumbKey) await c.env.KV.delete(thumbKey).catch(() => undefined);
      throw error;
    }

    try {
      await run(
        c.env.DB,
        `INSERT INTO media
          (id, slug, filename, mime_type, width, height, size_bytes, alt_text, ai_description, kv_key, thumbnail_kv_key, uploaded_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        body.slug,
        body.metadata.filename,
        actualMime,
        body.metadata.width,
        body.metadata.height,
        full.bytes.byteLength,
        body.metadata.altText,
        body.metadata.aiDescription,
        kvKey,
        thumbKey || kvKey,
        c.get("user")?.id ?? null,
        timestamp,
        timestamp,
      );
    } catch (error) {
      await c.env.KV.delete(kvKey).catch(() => undefined);
      if (thumbKey) await c.env.KV.delete(thumbKey).catch(() => undefined);
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("UNIQUE")) throw new AppError(409, "slug_conflict", "An image with this slug already exists");
      throw error;
    }

    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "media.upload",
      entityType: "media",
      entityId: id,
      detail: { slug: body.slug },
      ip: requestIp(c),
    });
    return ok(c, {
      id,
      slug: body.slug,
      url: `/media/${body.slug}.webp`,
      thumbnailUrl: `/media/${body.slug}/thumb.webp`,
    }, 201);
  });

  app.patch("/api/admin/media/:id", async (c) => {
    const id = c.req.param("id");
    const body = mediaMetadataSchema.parse(await c.req.json());
    const media = await first<MediaRow>(c.env.DB, "SELECT * FROM media WHERE id = ?", id);
    if (!media) throw new AppError(404, "not_found", "Media not found");
    await run(
      c.env.DB,
      "UPDATE media SET alt_text = ?, ai_description = ?, filename = ?, updated_at = ? WHERE id = ?",
      body.altText,
      body.aiDescription,
      body.filename,
      now(),
      id,
    );
    return ok(c, { updated: true });
  });

  app.delete("/api/admin/media/:id", async (c) => {
    const id = c.req.param("id");
    const media = await first<MediaRow>(c.env.DB, "SELECT * FROM media WHERE id = ?", id);
    if (!media) throw new AppError(404, "not_found", "Media not found");
    await c.env.KV.delete(media.kv_key);
    if (media.thumbnail_kv_key && media.thumbnail_kv_key !== media.kv_key) await c.env.KV.delete(media.thumbnail_kv_key);
    await run(c.env.DB, "DELETE FROM gallery_items WHERE media_id = ?", id);
    await run(c.env.DB, "DELETE FROM media WHERE id = ?", id);
    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "media.delete",
      entityType: "media",
      entityId: id,
      ip: requestIp(c),
    });
    return ok(c, { deleted: true });
  });
}
