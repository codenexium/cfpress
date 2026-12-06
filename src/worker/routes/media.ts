import type { Hono } from "hono";
import type { AppEnv } from "../env";
import { mediaMetadataSchema, mediaUploadSchema, paginationSchema } from "../../shared/schemas";
import { MAX_MEDIA_BYTES, MEDIA_PREFIX } from "../../shared/constants";
import type { MediaRow } from "../../shared/types";
import { all, first, logActivity, now, run } from "../db/client";
import { base64UrlDecode, randomId } from "../lib/crypto";
import { AppError, ok } from "../lib/response";
import { requestIp } from "../services/auth";
import { z } from "zod";
import { getImageProviderConfig } from "../services/settings";
import { storeImportedImage } from "../services/media-store";
import { fetchOutbound } from "../lib/outbound";

const IMAGE_PROVIDERS: Record<string, { base: string; keyParam: string }> = {
  unsplash: { base: "https://api.unsplash.com/search/photos", keyParam: "Authorization" },
  pexels: { base: "https://api.pexels.com/v1/search", keyParam: "Authorization" },
  pixabay: { base: "https://pixabay.com/api/", keyParam: "key" },
};

function imageSlug(provider: string, sourceId: string | number, fallback: string): string {
  return slugify(`${provider}-${sourceId}`) || slugify(fallback) || `image-${Date.now()}`;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-+$)/g, "")
    .slice(0, 120);
}

async function providerSearch(
  provider: string,
  query: string,
  limit: number,
  apiKey: string,
): Promise<Array<{ url: string; alt: string; sourceId: string; provider: string }>> {
  const config = IMAGE_PROVIDERS[provider];
  if (!config) throw new AppError(400, "unknown_provider", `Unknown image provider "${provider}"`);

  let url: string;
  let headers: Record<string, string> = {};
  if (provider === "unsplash") {
    url = `${config.base}?query=${encodeURIComponent(query)}&per_page=${Math.min(limit, 30)}&orientation=landscape`;
    headers["Authorization"] = `Client-ID ${apiKey}`;
  } else if (provider === "pexels") {
    url = `${config.base}?query=${encodeURIComponent(query)}&per_page=${Math.min(limit, 20)}`;
    headers["Authorization"] = apiKey;
  } else if (provider === "pixabay") {
    url = `${config.base}?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&per_page=${Math.min(limit, 50)}&image_type=photo`;
  } else {
    throw new AppError(400, "unknown_provider", `Unknown image provider "${provider}"`);
  }

  const response = await fetch(url, { headers });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new AppError(422, "provider_error", `${provider} search failed: ${response.status} ${text.slice(0, 200)}`);
  }
  const data = (await response.json()) as unknown;

  const results: Array<{ url: string; alt: string; sourceId: string; provider: string }> = [];
  if (provider === "unsplash") {
    const photos = (data as { results?: unknown[] }).results ?? [];
    for (const photo of photos) {
      const p = photo as Record<string, unknown>;
      const urls = p["urls"] as Record<string, unknown> | undefined;
      const imageUrl = typeof urls?.regular === "string" ? (urls.regular as string) : "";
      if (!imageUrl) continue;
      results.push({
        url: imageUrl,
        alt: typeof p.alt_description === "string" ? (p.alt_description as string) : query,
        sourceId: String(p.id ?? ""),
        provider: "unsplash",
      });
    }
  } else if (provider === "pexels") {
    const photos = (data as { photos?: unknown[] }).photos ?? [];
    for (const photo of photos) {
      const p = photo as Record<string, unknown>;
      const src = p["src"] as Record<string, unknown> | undefined;
      const imageUrl = typeof src?.large === "string" ? (src.large as string) : typeof src?.medium === "string"
        ? (src.medium as string)
        : "";
      if (!imageUrl) continue;
      results.push({
        url: imageUrl,
        alt: typeof p.alt === "string" ? (p.alt as string) : query,
        sourceId: String(p.id ?? ""),
        provider: "pexels",
      });
    }
  } else if (provider === "pixabay") {
    const hits = (data as { hits?: unknown[] }).hits ?? [];
    for (const hit of hits) {
      const h = hit as Record<string, unknown>;
      const imageUrl = typeof h.webformatURL === "string" ? (h.webformatURL as string) : typeof h.largeImageURL === "string"
        ? (h.largeImageURL as string)
        : "";
      if (!imageUrl) continue;
      results.push({
        url: imageUrl,
        alt: typeof h.tags === "string" ? (h.tags as string) : query,
        sourceId: String(h.id ?? ""),
        provider: "pixabay",
      });
    }
  }
  return results;
}

async function fetchImageBytes(imageUrl: string): Promise<{ bytes: Uint8Array; mime: string }> {
  const { response, bytes } = await fetchOutbound(imageUrl, {
    maxBytes: MAX_MEDIA_BYTES,
    timeoutMs: 15_000,
    headers: { accept: "image/webp,image/png,image/jpeg,image/*" },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (!bytes) throw new Error("The remote server returned an empty response");
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.startsWith("image/")) throw new Error("URL does not point to an image");
  const mime = sniffMime(bytes);
  if (!mime) throw new Error("URL does not point to a valid WebP, PNG, or JPEG image");
  return { bytes, mime };
}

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

  app.post("/api/admin/media/import", async (c) => {
    const body = z
      .object({
        provider: z.enum(["unsplash", "pexels", "pixabay"]),
        query: z.string().min(1).max(200),
        limit: z.coerce.number().int().min(1).max(24).default(6),
      })
      .parse(await c.req.json());
    const config = await getImageProviderConfig(c.env);
    const providerConfig = config[body.provider];
    if (!providerConfig?.enabled || !providerConfig.apiKey) {
      throw new AppError(400, "provider_not_configured", `${body.provider} is not enabled or missing an API key in Settings → API keys.`);
    }

    const results = await providerSearch(body.provider, body.query, body.limit, providerConfig.apiKey);
    const actorId = c.get("user")?.id ?? null;
    const created: Array<{ id: string; slug: string; url: string; alt: string }> = [];
    const errors: string[] = [];

    for (const result of results) {
      try {
        const slug = imageSlug(result.provider, result.sourceId, result.alt);
        const { bytes, mime } = await fetchImageBytes(result.url);
        if (bytes.byteLength > MAX_MEDIA_BYTES) {
          errors.push(`Skipped ${result.alt}: image exceeds the 20 MB limit`);
          continue;
        }
        const stored = await storeImportedImage(c.env, {
          slug,
          bytes,
          mime,
          altText: result.alt.slice(0, 500),
          aiDescription: `Imported from ${result.provider} · ${result.alt} · ${result.url}`,
          filename: `${slug}.${mime.split("/")[1] ?? "jpg"}`,
          uploadedBy: actorId,
        });
        created.push({ id: stored.id, slug: stored.slug, url: stored.url, alt: result.alt });
      } catch (error) {
        errors.push(`Failed to import "${result.alt}": ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    await logActivity(c.env, {
      actorId,
      actorEmail: c.get("user")?.email ?? "system",
      action: "media.import",
      entityType: "media",
      entityId: body.provider,
      detail: { provider: body.provider, query: body.query, imported: created.length, requested: results.length },
      ip: requestIp(c),
    });

    return ok(c, {
      provider: body.provider,
      query: body.query,
      imported: created.length,
      items: created,
      errors,
    }, created.length ? 201 : 200);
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
