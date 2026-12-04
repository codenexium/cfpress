import type { Env } from "../env";
import { MAX_MEDIA_BYTES, MEDIA_PREFIX } from "../../shared/constants";
import { now, run } from "../db/client";
import { AppError } from "../lib/response";
import { randomId } from "../lib/crypto";
import { uniqueMediaSlug } from "./content";

function decodeDataUrl(dataUrl: string): { bytes: Uint8Array; mime: string } {
  const match = /^data:(image\/(?:webp|png|jpeg));base64,(.+)$/i.exec(dataUrl);
  if (!match?.[1] || !match[2]) throw new AppError(400, "invalid_image", "Invalid image data");
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  if (bytes.byteLength > MAX_MEDIA_BYTES) throw new AppError(413, "too_large", "Image exceeds the 20 MB limit");
  return { bytes, mime: match[1] };
}

function pngDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  return { width: 0, height: 0 };
}

export interface StoreImageInput {
  slug: string;
  dataUrl: string;
  altText: string;
  aiDescription?: string;
  filename?: string;
  uploadedBy?: string | null;
}

export async function storeGeneratedImage(
  env: Env,
  input: StoreImageInput,
): Promise<{ id: string; slug: string; url: string }> {
  const decoded = decodeDataUrl(input.dataUrl);
  const dimensions = pngDimensions(decoded.bytes);
  const slug = await uniqueMediaSlug(env, input.slug);
  const id = randomId("med");
  const kvKey = `${MEDIA_PREFIX}${id}`;
  const timestamp = now();

  await env.KV.put(kvKey, decoded.bytes, { metadata: { slug, mime: decoded.mime } });

  try {
    await run(
      env.DB,
      `INSERT INTO media
        (id, slug, filename, mime_type, width, height, size_bytes, alt_text, ai_description,
         kv_key, thumbnail_kv_key, uploaded_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      slug,
      input.filename ?? `${slug}.webp`,
      decoded.mime,
      dimensions.width,
      dimensions.height,
      decoded.bytes.byteLength,
      input.altText,
      input.aiDescription ?? "",
      kvKey,
      kvKey,
      input.uploadedBy ?? null,
      timestamp,
      timestamp,
    );
  } catch (error) {
    await env.KV.delete(kvKey).catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("UNIQUE")) throw new AppError(409, "slug_conflict", "An image with that slug already exists");
    throw error;
  }

  return { id, slug, url: `/media/${slug}.webp` };
}
