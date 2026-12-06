import type { BlogListSettings, GallerySettings } from "../../shared/collection";
import {
  COLLECTION_ASPECT_RATIOS,
  COLLECTION_CAPTIONS,
  COLLECTION_HOVERS,
  COLLECTION_IMAGE_ACTIONS,
  COLLECTION_IMAGE_FITS,
  COLLECTION_LAYOUTS,
  DEFAULT_BLOG_LIST_SETTINGS,
  DEFAULT_GALLERY_SETTINGS,
} from "../../shared/collection";
import { blogListSettingsSchema, gallerySettingsSchema } from "../../shared/schemas";
import type { Env } from "../env";
import { AppError } from "../lib/response";
import { chat, extractJson } from "./ai";
import { sanitizeCollectionCss } from "./collection-style";
import { getAiConfig } from "./settings";

export type CollectionTarget = "gallery" | "blog-list";

const STYLE_KEYS = [
  "layout",
  "columns",
  "gap",
  "aspectRatio",
  "imageFit",
  "radius",
  "captions",
  "hover",
  "imageAction",
] as const;

const BLOG_CONTENT_KEYS = [
  "heading",
  "showHeading",
  "limit",
  "showImage",
  "showExcerpt",
  "showDate",
  "showCategory",
  "showReadMore",
  "emptyText",
] as const;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function pick(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) output[key] = source[key];
  }
  return output;
}

function systemPrompt(target: CollectionTarget, current: Record<string, unknown>): string {
  const contentRules =
    target === "blog-list"
      ? `You may also tune how much post metadata is shown using these optional keys:
- heading (string): list heading text
- showHeading (boolean)
- limit (integer 1-24): how many posts to show
- showImage, showExcerpt, showDate, showCategory, showReadMore (booleans)
- emptyText (string): message when there are no posts`
      : "";

  return `You are a senior web designer. Configure the visual design of a ${target} for a content site.

Return ONLY a JSON object with this shape:
{
  "settings": {
    "layout": one of ${JSON.stringify(COLLECTION_LAYOUTS)},
    "columns": integer 1-6,
    "gap": CSS length such as "1rem" or "12px",
    "aspectRatio": one of ${JSON.stringify(COLLECTION_ASPECT_RATIOS)},
    "imageFit": one of ${JSON.stringify(COLLECTION_IMAGE_FITS)},
    "radius": CSS length such as "0.75rem" (empty string uses the site radius),
    "captions": one of ${JSON.stringify(COLLECTION_CAPTIONS)},
    "hover": one of ${JSON.stringify(COLLECTION_HOVERS)},
    "imageAction": one of ${JSON.stringify(COLLECTION_IMAGE_ACTIONS)}
  },
  "css": "extra CSS scoped to the collection. Use & for the collection root, e.g. \\"& .cf-frame{box-shadow:0 10px 30px rgba(0,0,0,.2)}\\"",
  "notes": "one short sentence describing the look"
}

${contentRules}

Rules:
- Use only the keys above. Values must be valid JSON primitives.
- Keep custom CSS small (under 60 lines) and use only standard CSS.
- Target the existing classes: .cf-collection, .cf-item, .cf-frame, .cf-caption, and for blog lists .cf-post, .cf-post-title, .cf-post-meta, .cf-post-excerpt.
- Do not include <style> tags, scripts, @import, or url() to remote resources.
- Preserve the site's purpose and tone. Never invent colors with low contrast.

Current settings:
${JSON.stringify(current)}`;
}

export interface CollectionDesignResult {
  settings: GallerySettings | BlogListSettings;
  css: string;
  notes: string;
}

/**
 * Ask the configured AI provider for a gallery/blog-list design, then validate
 * the response against the same schemas the admin form uses. Invalid or
 * partially valid responses are merged over the current settings so a small
 * provider mistake never wipes the owner's configuration.
 */
export async function generateCollectionDesign(
  env: Env,
  input: { target: CollectionTarget; prompt: string; settings?: Record<string, unknown> | undefined },
): Promise<CollectionDesignResult> {
  const base =
    input.target === "blog-list"
      ? { ...DEFAULT_BLOG_LIST_SETTINGS, ...record(input.settings) }
      : { ...DEFAULT_GALLERY_SETTINGS, ...record(input.settings) };

  const config = await getAiConfig(env);
  if (!config.apiKey && config.provider !== "workers-ai" && !env.AI) {
    throw new AppError(400, "ai_not_configured", "Configure an AI provider in Settings → AI to generate a style.");
  }

  let result;
  try {
    result = await chat(
      env,
      config,
      [
        { role: "system", content: systemPrompt(input.target, base) },
        { role: "user", content: input.prompt },
      ],
      { maxTokens: 1600, temperature: 0.5 },
    );
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(502, "ai_provider_error", "The AI provider could not generate a design.", String(error));
  }

  const parsed = record(extractJson(result.text));
  if (!parsed.settings && !parsed.css) {
    throw new AppError(502, "ai_invalid_response", "The AI returned a design that could not be read. Try a more specific prompt.");
  }

  const aiSettings = pick(record(parsed.settings), STYLE_KEYS);
  if (input.target === "blog-list") {
    Object.assign(aiSettings, pick(record(parsed.settings), BLOG_CONTENT_KEYS));
  }

  const aiCss = typeof parsed.css === "string" ? sanitizeCollectionCss(parsed.css.slice(0, 20_000)) : "";
  const existingCss =
    typeof (base as Record<string, unknown>).customCss === "string"
      ? ((base as Record<string, unknown>).customCss as string)
      : "";

  const merged = {
    ...base,
    ...aiSettings,
    customCss: aiCss || existingCss,
    aiPrompt: input.prompt.slice(0, 2_000),
  };

  if (input.target === "blog-list") {
    return {
      settings: blogListSettingsSchema.parse(merged),
      css: aiCss,
      notes: typeof parsed.notes === "string" ? parsed.notes.slice(0, 500) : "",
    };
  }
  return {
    settings: gallerySettingsSchema.parse(merged),
    css: aiCss,
    notes: typeof parsed.notes === "string" ? parsed.notes.slice(0, 500) : "",
  };
}
