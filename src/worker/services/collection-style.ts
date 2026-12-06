import type { BlogListSettings, CollectionStyle, GallerySettings } from "../../shared/collection";
import { blogListSettingsSchema, gallerySettingsSchema } from "../../shared/schemas";
import type { Env } from "../env";
import { getSetting } from "../db/client";

/** Parse a JSON column, falling back to an empty object on bad input. */
export function safeJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    const parsed = JSON.parse(value) as T;
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function parseGallerySettings(row: { settings?: string | null }): GallerySettings {
  return gallerySettingsSchema.parse(safeJson(row.settings, {}));
}

export async function blogListSettings(env: Env): Promise<BlogListSettings> {
  return blogListSettingsSchema.parse(await getSetting<unknown>(env, "blog_list", {}));
}

/** Only allow simple CSS length values so user input cannot break the rule. */
export function cssLength(value: string, fallback: string): string {
  const v = (value ?? "").trim();
  if (!v) return fallback;
  return /^\d{1,4}(?:\.\d+)?(?:px|rem|em|%|vw|vh|vmin|vmax|ch|ex|pt)?$/.test(v) ? v : fallback;
}

/** Remove sequences that would close the surrounding <style> element. */
export function sanitizeCollectionCss(css: string): string {
  return css.replace(/\0/g, "").replace(/<\/style/gi, "<\\/style").replace(/<!--|-->/g, "");
}

/**
 * Custom CSS uses `&` for the collection root. If it does not contain `&` it is
 * treated as global CSS, which is useful for shared overrides.
 */
export function scopeCollectionCss(css: string, root: string): string {
  const trimmed = css.trim();
  if (!trimmed) return "";
  const scoped = trimmed.includes("&") ? trimmed.replace(/&/g, root) : trimmed;
  return sanitizeCollectionCss(scoped);
}

function minColumns(columns: number): number {
  return Math.max(1, Math.min(6, Math.trunc(columns) || 1));
}

/**
 * Builds the scoped stylesheet for one collection. The markup contract is:
 *   root > .cf-collection > .cf-item > (.cf-frame > img) + .cf-caption
 * plus optional `.cf-lb` lightbox panels appended after the items.
 */
export function collectionCss(selector: string, settings: CollectionStyle): string {
  const root = selector;
  const columns = minColumns(settings.columns);
  const gap = cssLength(settings.gap, "1rem");
  const radius = settings.radius.trim() ? cssLength(settings.radius, "var(--cf-radius)") : "var(--cf-radius)";
  const fit = settings.imageFit;
  const aspect = settings.aspectRatio;
  const rule = (body: string) => `${body}\n`;

  const parts: string[] = [
    `${root}{--cf-cols:${columns};--cf-gap:${gap};--cf-radius-item:${radius}}`,
    `${root} .cf-collection{display:grid;gap:var(--cf-gap);grid-template-columns:repeat(var(--cf-cols),minmax(0,1fr))}`,
    `${root} .cf-item{margin:0;min-width:0;position:relative;transition:transform .28s ease,box-shadow .28s ease}`,
    `${root} .cf-frame{display:block;position:relative;overflow:hidden;border-radius:var(--cf-radius-item);background:var(--cf-border);color:inherit;text-decoration:none}`,
    `${root} .cf-frame img{display:block;width:100%;height:100%;object-fit:${fit};transition:transform .5s ease,opacity .35s ease}`,
    `@media (max-width:1100px){${root}{--cf-cols:${Math.min(columns, 3)}}}`,
    `@media (max-width:820px){${root}{--cf-cols:${Math.min(columns, 2)}}}`,
    `@media (max-width:520px){${root}{--cf-cols:1}}`,
  ];

  if (aspect === "auto") {
    parts.push(`${root} .cf-frame img{height:auto}`);
  } else {
    parts.push(`${root} .cf-frame{aspect-ratio:${aspect}}`);
  }

  switch (settings.captions) {
    case "overlay":
      parts.push(
        `${root} .cf-caption{position:absolute;inset:auto 0 0 0;padding:2.5rem 1rem .9rem;font-size:.875rem;color:#fff;background:linear-gradient(to top,rgba(15,23,42,.84),transparent);border-radius:0 0 var(--cf-radius-item) var(--cf-radius-item)}`,
      );
      break;
    case "none":
      parts.push(`${root} .cf-caption{display:none}`);
      break;
    default:
      parts.push(`${root} .cf-caption{padding:.7rem .9rem;font-size:.875rem;color:var(--cf-muted)}`);
  }

  switch (settings.hover) {
    case "zoom":
      parts.push(`${root} .cf-item:hover .cf-frame img{transform:scale(1.06)}`);
      break;
    case "lift":
      parts.push(
        `${root} .cf-item:hover{transform:translateY(-4px)}`,
        `${root} .cf-item:hover .cf-frame{box-shadow:0 18px 40px -28px rgba(15,23,42,.65)}`,
      );
      break;
    case "fade":
      parts.push(`${root} .cf-item:hover .cf-frame img{opacity:.78}`);
      break;
    default:
      break;
  }

  switch (settings.layout) {
    case "masonry":
      parts.push(
        `${root} .cf-collection{display:block;column-count:var(--cf-cols);column-gap:var(--cf-gap)}`,
        `${root} .cf-item{display:inline-block;width:100%;break-inside:avoid;margin:0 0 var(--cf-gap)}`,
        `${root} .cf-frame{aspect-ratio:auto}`,
        `${root} .cf-frame img{height:auto}`,
      );
      break;
    case "carousel":
      parts.push(
        `${root} .cf-collection{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;gap:var(--cf-gap);padding-bottom:.5rem;scrollbar-width:thin}`,
        `${root} .cf-item{flex:0 0 calc((100% - (var(--cf-cols) - 1) * var(--cf-gap)) / var(--cf-cols));scroll-snap-align:start}`,
        `@media (max-width:820px){${root} .cf-item{flex-basis:calc((100% - var(--cf-gap)) / 2)}}`,
        `@media (max-width:520px){${root} .cf-item{flex-basis:86%}}`,
      );
      break;
    case "list":
      parts.push(
        `${root} .cf-collection{display:flex;flex-direction:column;gap:var(--cf-gap)}`,
        `${root} .cf-item{display:grid;grid-template-columns:minmax(110px,30%) minmax(0,1fr);align-items:center;gap:1rem;background:var(--cf-surface);border:1px solid var(--cf-border);border-radius:var(--cf-radius-item);overflow:hidden}`,
        `${root} .cf-frame{border-radius:0;aspect-ratio:${aspect === "auto" ? "4/3" : aspect}}`,
        `${root} .cf-caption{position:static;padding:.75rem 1rem .75rem 0;background:none;color:var(--cf-muted);border-radius:0}`,
        `@media (max-width:520px){${root} .cf-item{grid-template-columns:1fr}${root} .cf-caption{padding:0 .9rem .9rem}}`,
      );
      break;
    case "justified":
      parts.push(
        `${root} .cf-collection{display:flex;flex-wrap:wrap;gap:var(--cf-gap)}`,
        `${root} .cf-item{flex:1 1 calc((100% - (var(--cf-cols) - 1) * var(--cf-gap)) / var(--cf-cols));min-width:160px}`,
      );
      break;
    case "mosaic":
      parts.push(
        `${root} .cf-item:first-child{grid-column:span 2;grid-row:span 2}`,
        `@media (max-width:520px){${root} .cf-item:first-child{grid-column:span 1;grid-row:span 1}}`,
      );
      break;
    default:
      break;
  }

  if (settings.imageAction === "lightbox") {
    parts.push(
      `${root} .cf-lb{position:fixed;inset:0;z-index:1000;display:none;align-items:center;justify-content:center;flex-direction:column;gap:1rem;padding:clamp(1rem,4vw,3rem);background:rgba(15,23,42,.94)}`,
      `${root} .cf-lb:target{display:flex}`,
      `${root} .cf-lb img{max-width:min(94vw,1400px);max-height:80vh;width:auto;height:auto;object-fit:contain;border-radius:var(--cf-radius-item)}`,
      `${root} .cf-lb-caption{color:#fff;font-size:.9rem;max-width:80ch;text-align:center}`,
      `${root} .cf-lb-close{position:absolute;top:.75rem;right:1.25rem;color:#fff;font-size:2.25rem;line-height:1;text-decoration:none;opacity:.85}`,
      `${root} .cf-lb-close:hover{opacity:1}`,
    );
  }

  const custom = scopeCollectionCss(settings.customCss, root);
  if (custom) parts.push(custom);

  return parts.map(rule).join("");
}
