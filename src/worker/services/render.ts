import type { Env } from "../env";
import type {
  BlogPostRow,
  ComponentRow,
  GalleryItemRow,
  GalleryRow,
  MediaRow,
  PageRow,
} from "../../shared/types";
import { parseTags } from "../../shared/tags";
import { all, first, getSetting } from "../db/client";
import { designTokens, getAppearance, getBusinessProfile, siteName, siteTagline, siteUrl } from "./settings";
import { escapeAttribute, escapeHtml, sha256Hex } from "../lib/crypto";
import { generatePageCss } from "../lib/css";
import { stripActiveContent } from "../lib/html";
import type { BlogListSettings, GallerySettings } from "../../shared/collection";
import { blogListSettings, collectionCss, parseGallerySettings } from "./collection-style";

export class RenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RenderError";
  }
}

// Strip unresolved {{designTokens.X}} / {{appearance.X}} template references
// (emitted by some AI providers), including malformed/unclosed forms such as
// {{designTokens.primary]]], so they never reach the tag parser as unknown or
// unclosed tags. Replace with the corresponding CSS variable.
export function stripTemplateTokens(html: string, siteUrlValue = ""): string {
  return html
    .replace(/\{\{(designTokens|appearance)\.([a-zA-Z0-9_-]+)\}\}/g, "var(--cf-$2)")
    .replace(/\{\{(designTokens|appearance)\.([a-zA-Z0-9_-]+)\]+\s*/g, "var(--cf-$2) ")
    .replace(/\{\{site\.url\}\}/g, siteUrlValue);
}

interface PluginManifestView {
  slug: string;
  name: string;
  shortcodes: Array<{ name: string; html: string; css: string; js: string; description: string }>;
  aiInstructions: string;
}

interface RenderState {
  env: Env;
  origin: string;
  strict: boolean;
  preview: boolean;
  components: Map<string, ComponentRow>;
  plugins: PluginManifestView[];
  css: string[];
  scripts: string[];
  stack: string[];
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function lookupBusiness(profile: Record<string, unknown>, key: string): unknown {
  const parts = key.split(".");
  let value: unknown = profile;
  for (const part of parts) {
    if (!value || typeof value !== "object") return "";
    value = (value as Record<string, unknown>)[part];
  }
  return value ?? "";
}

function serializeBusinessValue(value: unknown): string {
  if (Array.isArray(value) || (value && typeof value === "object")) return escapeHtml(JSON.stringify(value));
  return escapeHtml(String(value));
}

async function loadComponents(env: Env): Promise<Map<string, ComponentRow>> {
  const rows = await all<ComponentRow>(env.DB, "SELECT * FROM components ORDER BY updated_at DESC");
  return new Map(rows.map((row) => [row.slug, row]));
}

async function loadPluginViews(env: Env): Promise<PluginManifestView[]> {
  const rows = await all<{ slug: string; manifest_json: string; name: string }>(
    env.DB,
    "SELECT slug, name, manifest_json FROM plugins WHERE status = 'active' ORDER BY installed_at",
  );
  const plugins: PluginManifestView[] = [];
  for (const row of rows) {
    try {
      const manifest = JSON.parse(row.manifest_json) as {
        shortcodes?: Array<{ name: string; html?: string; css?: string; js?: string; description?: string }>;
        aiInstructions?: string;
      };
      plugins.push({
        slug: row.slug,
        name: row.name,
        aiInstructions: manifest.aiInstructions ?? "",
        shortcodes: (manifest.shortcodes ?? []).map((shortcode) => ({
          name: shortcode.name,
          html: shortcode.html ?? "",
          css: shortcode.css ?? "",
          js: shortcode.js ?? "",
          description: shortcode.description ?? "",
        })),
      });
    } catch {
      // Skip malformed manifests; install validation prevents this in normal use.
    }
  }
  return plugins;
}

function galleryHref(
  settings: GallerySettings,
  slug: string,
  index: number,
  mediaSlug: string,
): string {
  if (settings.imageAction === "lightbox") return `#cf-lb-${slug}-${index}`;
  if (settings.imageAction === "file") return `/media/${encodeURIComponent(mediaSlug)}.webp`;
  return "";
}

async function renderGallery(
  state: RenderState,
  slug: string,
  override?: GallerySettings,
): Promise<string> {
  const gallery = await first<GalleryRow>(state.env.DB, "SELECT * FROM galleries WHERE slug = ?", slug);
  if (!gallery) return "";
  const settings = override ?? parseGallerySettings(gallery);
  const rows = await all<GalleryItemRow & MediaRow>(
    state.env.DB,
    `SELECT gi.*, m.slug AS media_slug, m.alt_text, m.width, m.height
     FROM gallery_items gi
     JOIN media m ON m.id = gi.media_id
     WHERE gi.gallery_id = ?
     ORDER BY gi.sort_order ASC, gi.created_at ASC`,
    gallery.id,
  );

  const root = `.cf-gallery[data-gallery="${escapeAttribute(gallery.slug)}"]`;
  state.css.push(collectionCss(root, settings));

  const figures: string[] = [];
  const lightboxes: string[] = [];
  rows.forEach((item, index) => {
    const mediaSlug = (item as unknown as { media_slug: string }).media_slug;
    const alt = item.alt_text || gallery.name;
    const caption = item.caption ? escapeHtml(item.caption) : "";
    const href = galleryHref(settings, gallery.slug, index, mediaSlug);
    const image = `<img src="/media/${encodeURIComponent(mediaSlug)}.webp" alt="${escapeAttribute(alt)}" width="${item.width}" height="${item.height}" loading="lazy" decoding="async">`;
    const frame = href
      ? `<a class="cf-frame" href="${escapeAttribute(href)}"${settings.imageAction === "file" ? ' target="_blank" rel="noopener"' : ""}>${image}</a>`
      : `<div class="cf-frame">${image}</div>`;
    const figcaption = caption ? `<figcaption class="cf-caption">${caption}</figcaption>` : "";
    figures.push(`<figure class="cf-item">${frame}${figcaption}</figure>`);
    if (settings.imageAction === "lightbox") {
      lightboxes.push(
        `<div class="cf-lb" id="cf-lb-${escapeAttribute(gallery.slug)}-${index}" role="dialog" aria-modal="true" aria-label="${escapeAttribute(caption || alt)}"><a class="cf-lb-close" href="#!" aria-label="Close">&times;</a><img src="/media/${encodeURIComponent(mediaSlug)}.webp" alt="${escapeAttribute(alt)}" loading="lazy">${caption ? `<span class="cf-lb-caption">${caption}</span>` : ""}</div>`,
      );
    }
  });

  return `<div class="cf-gallery cf-layout-${settings.layout}" data-gallery="${escapeAttribute(gallery.slug)}" data-layout="${settings.layout}" data-columns="${settings.columns}"><div class="cf-collection">${figures.join("")}</div>${lightboxes.join("")}</div>`;
}

async function renderMedia(env: Env, slug: string): Promise<string> {
  const media = await first<MediaRow>(env.DB, "SELECT * FROM media WHERE slug = ?", slug);
  if (!media) return "";
  return `<img src="/media/${encodeURIComponent(media.slug)}.webp" alt="${escapeAttribute(media.alt_text)}" width="${media.width}" height="${media.height}" loading="lazy" decoding="async">`;
}

type BlogCardPost = BlogPostRow & {
  cover_slug?: string | null;
  category_name?: string | null;
  category_slug?: string | null;
};

function blogCard(post: BlogCardPost, settings: BlogListSettings, headingLevel: 2 | 3): string {
  const image =
    settings.showImage && post.cover_slug
      ? `<a class="cf-frame" href="${escapeAttribute(post.path)}"><img src="/media/${encodeURIComponent(post.cover_slug)}.webp" alt="" width="720" height="420" loading="lazy" decoding="async"></a>`
      : "";
  const metaParts: string[] = [];
  if (settings.showCategory && post.category_name) {
    metaParts.push(escapeHtml(post.category_name));
  }
  if (settings.showDate) {
    metaParts.push(
      escapeHtml(
        new Date(post.published_at ?? post.created_at).toLocaleDateString("en-US", {
          year: "numeric",
          month: "long",
          day: "numeric",
        }),
      ),
    );
  }
  const meta = metaParts.length ? `<p class="cf-post-meta">${metaParts.join(" · ")}</p>` : "";
  const excerpt =
    settings.showExcerpt && post.excerpt ? `<p class="cf-post-excerpt">${escapeHtml(post.excerpt)}</p>` : "";
  const readMore = settings.showReadMore
    ? `<a class="cf-post-more" href="${escapeAttribute(post.path)}">Read article →</a>`
    : "";
  const heading = `<h${headingLevel} class="cf-post-title"><a href="${escapeAttribute(post.path)}">${escapeHtml(post.title)}</a></h${headingLevel}>`;
  return `<article class="cf-item cf-post${image ? "" : " cf-no-image"}">${image}<div class="cf-post-body">${meta}${heading}${excerpt}${readMore}</div></article>`;
}

function blogCollectionCss(selector: string, settings: BlogListSettings): string {
  return `${collectionCss(selector, settings)}${[
    `${selector} .cf-collection-heading{font-size:clamp(1.5rem,4vw,2rem);margin:0 0 1.25rem}`,
    `${selector} .cf-post{background:var(--cf-surface);border:1px solid var(--cf-border);border-radius:var(--cf-radius-item);overflow:hidden}`,
    `${selector} .cf-post-body{display:flex;flex-direction:column;gap:.45rem;padding:1rem}`,
    `${selector} .cf-post-meta{margin:0;font-size:.72rem;letter-spacing:.05em;text-transform:uppercase;color:var(--cf-muted)}`,
    `${selector} .cf-post-title{margin:0;font-size:1.15rem;line-height:1.3}`,
    `${selector} .cf-post-title a{color:var(--cf-slate);text-decoration:none}`,
    `${selector} .cf-post-title a:hover{color:var(--cf-primary)}`,
    `${selector} .cf-post-excerpt{margin:0;font-size:.9rem;color:var(--cf-muted)}`,
    `${selector} .cf-post-more{font-size:.85rem;font-weight:600;color:var(--cf-primary);text-decoration:none;margin-top:.25rem}`,
    `${selector} .cf-collection-empty{margin:0;color:var(--cf-muted)}`,
  ]
    .map((part) => `${part}\n`)
    .join("")}`;
}

function blogListHeading(settings: BlogListSettings): string {
  return settings.showHeading && settings.heading.trim()
    ? `<h2 class="cf-collection-heading">${escapeHtml(settings.heading)}</h2>`
    : "";
}

async function renderBlogListEmbed(state: RenderState, override?: BlogListSettings): Promise<string> {
  const settings = override ?? (await blogListSettings(state.env));
  const posts = await all<BlogCardPost>(
    state.env.DB,
    `SELECT p.*, m.slug AS cover_slug, c.name AS category_name, c.slug AS category_slug
     FROM blog_posts p
     LEFT JOIN media m ON m.id = p.cover_media_id
     LEFT JOIN blog_categories c ON c.id = p.category_id
     WHERE ${state.preview ? "1 = 1" : "p.status = 'published'"}
     ORDER BY p.published_at DESC, p.created_at DESC
     LIMIT ${settings.limit}`,
  );
  const selector = ".cf-blog-list";
  state.css.push(blogCollectionCss(selector, settings));
  const cards = posts.map((post) => blogCard(post, settings, 3)).join("");
  const collection = cards
    ? `<div class="cf-collection">${cards}</div>`
    : `<p class="cf-collection-empty">${escapeHtml(settings.emptyText)}</p>`;
  return `<section class="cf-blog-list cf-layout-${settings.layout}" data-layout="${settings.layout}" data-columns="${settings.columns}">${blogListHeading(settings)}${collection}</section>`;
}

async function renderBlogPostEmbed(env: Env, post: BlogPostRow, options: { origin: string; preview?: boolean }): Promise<string> {
  const state = await stateFor(env, options.origin, false, options.preview ?? false);
  const appearance = await getAppearance(env);
  const siteUrlValue = await siteUrl(env);
  const category = post.category_id
    ? await first<{ name: string; slug: string }>(env.DB, "SELECT name, slug FROM blog_categories WHERE id = ?", post.category_id)
    : null;
  const tags = await all<{ name: string; slug: string }>(
    env.DB,
    `SELECT t.name, t.slug FROM blog_tags t JOIN blog_post_tags pt ON pt.tag_id = t.id WHERE pt.post_id = ?`,
    post.id,
  );
  let body = `<article class="cf-container cf-prose" style="padding-block:4rem"><header><p style="color:var(--cf-primary);font-weight:600">${escapeHtml(category?.name ?? "Journal")}</p><h1 style="font-size:clamp(2.2rem,6vw,4rem)">${escapeHtml(post.title)}</h1><p style="color:var(--cf-muted)">${new Date(post.published_at ?? post.created_at).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}</p></header>${await resolveTags(state, stripTemplateTokens(post.html, siteUrlValue))}<footer style="margin-top:3rem;display:flex;gap:.5rem;flex-wrap:wrap">${tags.map((tag) => `<a href="/blog/tag/${escapeAttribute(tag.slug)}" style="border:1px solid var(--cf-border);border-radius:999px;padding:.35rem .75rem;font-size:.875rem">${escapeHtml(tag.name)}</a>`).join("")}</footer></article>`;
  if (post.include_header && appearance.defaultHeaderComponent) {
    const component = state.components.get(appearance.defaultHeaderComponent);
    if (component) {
      body = `${await resolveTags(state, stripTemplateTokens(component.html, siteUrlValue))}${body}`;
      if (component.css) state.css.push(stripTemplateTokens(component.css));
    }
  }
  if (post.include_footer && appearance.defaultFooterComponent) {
    const component = state.components.get(appearance.defaultFooterComponent);
    if (component) {
      body = `${body}${await resolveTags(state, stripTemplateTokens(component.html, siteUrlValue))}`;
      if (component.css) state.css.push(stripTemplateTokens(component.css));
    }
  }
  return body;
}

function findPluginShortcode(
  plugins: PluginManifestView[],
  key: string,
  attrs: Readonly<Record<string, string>> = {},
): {
  plugin: PluginManifestView;
  shortcode: PluginManifestView["shortcodes"][number];
  arg: string;
  attrs: Readonly<Record<string, string>>;
} | null {
  const slash = key.indexOf("/");
  const slugPart = slash === -1 ? key : key.slice(0, slash);
  const rest = slash === -1 ? "" : key.slice(slash + 1);
  const colon = rest.indexOf(":");
  const shortcodePart = colon === -1 ? rest : rest.slice(0, colon);
  const arg = colon === -1 ? "" : rest.slice(colon + 1);
  const plugin = plugins.find((candidate) => candidate.slug === slugPart);
  if (!plugin) return null;
  const shortcode = shortcodePart
    ? plugin.shortcodes.find((candidate) => candidate.name === shortcodePart)
    : plugin.shortcodes[0];
  return shortcode ? { plugin, shortcode, arg, attrs } : null;
}

async function resolveTags(state: RenderState, html: string, depth = 0): Promise<string> {
  if (depth > 20) throw new RenderError("Component nesting exceeds 20 levels");
  const tags = parseTags(html);
  if (!tags.length) return html;

  const profile = record(await getBusinessProfile(state.env));
  let output = "";
  let cursor = 0;

  for (const tag of tags) {
    output += html.slice(cursor, tag.start);
    cursor = tag.end;

    switch (tag.kind) {
      case "component": {
        const component = state.components.get(tag.key);
        if (!component) {
          if (state.strict) throw new RenderError(`Missing component: ${tag.key}`);
          output += `<!-- missing component: ${escapeHtml(tag.key)} -->`;
          break;
        }
        if (state.stack.includes(component.slug)) {
          throw new RenderError(`Component cycle detected: ${[...state.stack, component.slug].join(" -> ")}`);
        }
        if (component.css) state.css.push(stripTemplateTokens(component.css));
        state.stack.push(component.slug);
        output += await resolveTags(state, component.html, depth + 1);
        state.stack.pop();
        break;
      }
      case "gallery":
        output += await renderGallery(state, tag.key);
        break;
      case "media":
        output += await renderMedia(state.env, tag.key);
        break;
      case "blog-list":
        output += await renderBlogListEmbed(state);
        break;
      case "blog-post": {
        const post = await first<BlogPostRow>(
          state.env.DB,
          `SELECT * FROM blog_posts WHERE slug = ?${state.preview ? "" : " AND status = 'published'"}`,
          tag.key,
        );
        if (post) {
          output += await renderBlogPostEmbed(state.env, post, { origin: state.origin, preview: state.preview });
        } else if (state.strict) {
          throw new RenderError(`Missing blog post: ${tag.key}`);
        } else {
          output += `<!-- missing blog post: ${escapeHtml(tag.key)} -->`;
        }
        break;
      }
      case "business":
        output += serializeBusinessValue(lookupBusiness(profile, tag.key));
        break;
      case "plugin": {
        const match = findPluginShortcode(state.plugins, tag.key, tag.attrs);
        if (!match) {
          if (state.strict) throw new RenderError(`Missing plugin shortcode: ${tag.key}`);
          output += `<!-- missing plugin shortcode: ${escapeHtml(tag.key)} -->`;
          break;
        }
        if (match.shortcode.css) state.css.push(match.shortcode.css);
        if (match.shortcode.js) state.scripts.push(match.shortcode.js);
        // `{{plugin.arg}}` carries the optional per-form argument, e.g.
        // `{{plugin:cn-form/form:newsletter}}` → "newsletter". Empty when omitted.
        // `{{plugin.attrs}}` is the attribute map as escaped JSON, and
        // `{{plugin.attr.name}}` resolves a single attribute. All three are
        // escaped for attribute context; a single pass keeps a value that
        // contains another token from being expanded twice.
        //
        // Opening braces are encoded as entities so a mustache token inside an
        // attribute value (for example a WhatsApp message template like
        // `{{page.title}}`) survives this pass for the browser-side plugin to
        // resolve, instead of being expanded or rejected by the tag parser.
        const encodeBraces = (value: string): string => value.replace(/\{/g, "&#123;");
        const attrsJson = JSON.stringify(match.attrs ?? {});
        const shortcodeHtml = match.shortcode.html.replace(
          /\{\{\s*plugin\.(arg|attrs|attr\.([a-zA-Z0-9_-]+))\s*\}\}/g,
          (_token, kind: string, attributeName: string) => {
            if (kind === "arg") return escapeAttribute(match.arg);
            if (kind === "attrs") return encodeBraces(escapeAttribute(attrsJson));
            return encodeBraces(escapeAttribute(match.attrs?.[attributeName] ?? ""));
          },
        );
        output += await resolveTags(state, shortcodeHtml, depth + 1);
        break;
      }
    }
  }
  output += html.slice(cursor);
  return output;
}

async function stateFor(env: Env, origin: string, strict: boolean, preview = false): Promise<RenderState> {
  return {
    env,
    origin,
    strict,
    preview,
    components: await loadComponents(env),
    plugins: await loadPluginViews(env),
    css: [],
    scripts: [],
    stack: [],
  };
}

function documentShell(input: {
  title: string;
  description: string;
  canonical: string;
  body: string;
  css: string;
  scripts: string[];
  allowScripts: boolean;
  image?: string;
  noindex?: boolean;
}): string {
  const title = escapeHtml(input.title);
  const description = escapeAttribute(input.description);
  const ogImage = input.image
    ? `<meta property="og:image" content="${escapeAttribute(input.image)}">`
    : "";
  const scripts = input.allowScripts
    ? input.scripts.filter(Boolean).map((script) => `<script>${script.replace(/<\/script/gi, "<\\/script")}</script>`).join("\n")
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
<link rel="canonical" href="${escapeAttribute(input.canonical)}">
<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
${ogImage}
<meta name="twitter:card" content="summary_large_image">
<meta name="generator" content="CFPress">
${input.noindex ? '<meta name="robots" content="noindex,nofollow">' : ""}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="icon" href="/favicon.ico">
<style>${input.css}</style>
</head>
<body>
${input.body}
${scripts}
</body>
</html>`;
}

export interface RenderedPageResult {
  html: string;
  contentHash: string;
}

export interface DryRunResult {
  html: string | null;
  warnings: string[];
  errors: string[];
}

export async function dryRunRenderPage(
  env: Env,
  page: Pick<
    PageRow,
    | "title"
    | "html"
    | "css"
    | "excerpt"
    | "seo_title"
    | "seo_description"
    | "og_image"
    | "path"
    | "include_header"
    | "include_footer"
    | "allow_scripts"
  >,
  options: { origin: string; preview?: boolean },
): Promise<DryRunResult> {
  const errors: string[] = [];
  try {
    const rendered = await renderPageDocument(env, page, { origin, preview: options.preview ?? false, strict: true });
    return { html: rendered.html, warnings: [], errors };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(message);
    // Fall back to non-strict render so the user can still see partial output
    try {
      const rendered = await renderPageDocument(env, page, {
        origin,
        preview: options.preview ?? false,
        strict: false,
      });
      return { html: rendered.html, warnings: [], errors };
    } catch {
      return { html: null, warnings: [], errors };
    }
  }
}

export async function dryRunRenderComponent(
  env: Env,
  component: Pick<ComponentRow, "html" | "css">,
  options: { origin: string },
): Promise<DryRunResult> {
  const errors: string[] = [];
  const runRender = async (strict: boolean): Promise<DryRunResult> => {
    const state = await stateFor(env, options.origin, strict);
    const appearance = await getAppearance(env);
    const resolved = await resolveTags(state, stripTemplateTokens(component.html));
    const tokens = await designTokens(env);
    const appearanceCss = appearance.globalCss ?? "";
    const css = await generatePageCss(tokens, resolved, [appearanceCss, ...state.css].join("\n"));
    const html = documentShell({
      title: "Component preview",
      description: "",
      canonical: `${options.origin}/`,
      body: resolved,
      css,
      scripts: state.scripts,
      allowScripts: true,
    });
    return { html, warnings: [], errors };
  };
  try {
    return await runRender(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(message);
    try {
      return await runRender(false);
    } catch {
      return { html: null, warnings: [], errors };
    }
  }
}

export async function dryRunRenderGallery(
  env: Env,
  gallery: Pick<GalleryRow, "slug">,
  options: { origin: string; settings?: GallerySettings },
): Promise<DryRunResult> {
  const errors: string[] = [];
  try {
    const state = await stateFor(env, options.origin, true, true);
    const rendered = await renderGallery(state, gallery.slug, options.settings);
    const tokens = await designTokens(env);
    const appearance = await getAppearance(env);
    const css = await generatePageCss(tokens, rendered, [appearance.globalCss, ...state.css].join("\n"));
    const html = documentShell({
      title: "Gallery preview",
      description: "",
      canonical: `${options.origin}/`,
      body: rendered,
      css,
      scripts: state.scripts,
      allowScripts: true,
      noindex: true,
    });
    return { html, warnings: [], errors };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(message);
    return { html: null, warnings: [], errors };
  }
}

export async function dryRunRenderBlogList(
  env: Env,
  options: { origin: string; settings?: BlogListSettings },
): Promise<DryRunResult> {
  const errors: string[] = [];
  try {
    const state = await stateFor(env, options.origin, true, true);
    const rendered = await renderBlogListEmbed(state, options.settings);
    const tokens = await designTokens(env);
    const appearance = await getAppearance(env);
    const css = await generatePageCss(tokens, rendered, [appearance.globalCss, ...state.css].join("\n"));
    const html = documentShell({
      title: "Blog list preview",
      description: "",
      canonical: `${options.origin}/blog`,
      body: `<main class="cf-container" style="padding-block:4rem">${rendered}</main>`,
      css,
      scripts: state.scripts,
      allowScripts: true,
      noindex: true,
    });
    return { html, warnings: [], errors };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(message);
    return { html: null, warnings: [], errors };
  }
}

export async function dryRunRenderPost(
  env: Env,
  post: BlogPostRow,
  options: { origin: string; preview?: boolean },
): Promise<DryRunResult> {
  const errors: string[] = [];
  try {
    const html = await renderBlogPost(env, post, { origin, preview: options.preview ?? false });
    return { html, warnings: [], errors };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(message);
    return { html: null, warnings: [], errors };
  }
}

export async function renderPageDocument(
  env: Env,
  page: Pick<
    PageRow,
    | "title"
    | "html"
    | "css"
    | "excerpt"
    | "seo_title"
    | "seo_description"
    | "og_image"
    | "path"
    | "include_header"
    | "include_footer"
    | "allow_scripts"
  >,
  options: { origin: string; preview?: boolean; strict?: boolean },
): Promise<RenderedPageResult> {
  const state = await stateFor(env, options.origin, options.strict ?? false, options.preview ?? false);
  const appearance = await getAppearance(env);
  const name = await siteName(env);
  const tagline = await siteTagline(env);
  const siteUrlValue = await siteUrl(env);
  // Strip unresolved {{designTokens.X}} / {{appearance.X}} / {{site.url}} template references
  // (emitted by some AI providers), including malformed/unclosed forms such as
  // {{designTokens.primary]]], so they never reach the tag parser as unknown or
  // unclosed tags. Replace with the corresponding CSS variable or site URL.
  let pageHtml = page.html
    .replace(/\{\{(designTokens|appearance)\.([a-zA-Z0-9_-]+)\}\}/g, "var(--cf-$2)")
    .replace(/\{\{(designTokens|appearance)\.([a-zA-Z0-9_-]+)\]+\s*/g, "var(--cf-$2) ")
    .replace(/\{\{site\.url\}\}/g, siteUrlValue);
  let body = await resolveTags(state, pageHtml);

  if (page.include_header && appearance.defaultHeaderComponent) {
    const component = state.components.get(appearance.defaultHeaderComponent);
    if (component) {
      state.stack.push(component.slug);
      body = `${await resolveTags(state, stripTemplateTokens(component.html, siteUrlValue))}${body}`;
      state.stack.pop();
      if (component.css) state.css.push(stripTemplateTokens(component.css));
    }
  }
  if (page.include_footer && appearance.defaultFooterComponent) {
    const component = state.components.get(appearance.defaultFooterComponent);
    if (component) {
      state.stack.push(component.slug);
      body = `${body}${await resolveTags(state, stripTemplateTokens(component.html, siteUrlValue))}`;
      state.stack.pop();
      if (component.css) state.css.push(stripTemplateTokens(component.css));
    }
  }

  if (!page.allow_scripts) body = stripActiveContent(body);
  const tokens = await designTokens(env);
  const appearanceCss = appearance.globalCss ?? "";
  const css = await generatePageCss(tokens, body, [appearanceCss, ...state.css].join("\n"));
  const title = page.seo_title || `${page.title}${name ? ` | ${name}` : ""}`;
  const description = page.seo_description || page.excerpt || tagline;
  const canonical = `${options.origin}${page.path === "/" ? "/" : page.path}`;
  const html = documentShell({
    title,
    description,
    canonical,
    body,
    css,
    scripts: state.scripts,
    allowScripts: Boolean(page.allow_scripts),
    ...(page.og_image ? { image: page.og_image } : {}),
    ...(options.preview ? { noindex: true } : {}),
  });
  return { html, contentHash: await sha256Hex(html) };
}

export async function renderBlogIndex(
  env: Env,
  options: { origin: string; page?: number; category?: string; tag?: string },
): Promise<string> {
  const filters: string[] = ["p.status = 'published'"];
  const bindings: unknown[] = [];
  if (options.category) {
    filters.push("c.slug = ?");
    bindings.push(options.category);
  }
  if (options.tag) {
    filters.push("EXISTS (SELECT 1 FROM blog_post_tags bpt JOIN blog_tags bt ON bt.id = bpt.tag_id WHERE bpt.post_id = p.id AND bt.slug = ?)");
    bindings.push(options.tag);
  }
  const perPage = 10;
  const page = Math.max(1, options.page ?? 1);
  bindings.push(perPage, (page - 1) * perPage);
  const posts = await all<BlogPostRow & { category_name: string | null; category_slug: string | null; cover_slug: string | null }>(
    env.DB,
    `SELECT p.*, c.name AS category_name, c.slug AS category_slug, m.slug AS cover_slug
     FROM blog_posts p
     LEFT JOIN blog_categories c ON c.id = p.category_id
     LEFT JOIN media m ON m.id = p.cover_media_id
     WHERE ${filters.join(" AND ")}
     ORDER BY p.published_at DESC, p.created_at DESC
     LIMIT ? OFFSET ?`,
    ...bindings,
  );
  const state = await stateFor(env, options.origin, false);
  const appearance = await getAppearance(env);
  const name = await siteName(env);
  const siteUrlValue = await siteUrl(env);
  const settings = await blogListSettings(env);
  const cards = posts.map((post) => blogCard(post, settings, 2)).join("");
  const collection = cards
    ? `<div class="cf-collection">${cards}</div>`
    : `<p class="cf-collection-empty">${escapeHtml(settings.emptyText)}</p>`;
  state.css.push(blogCollectionCss(".cf-blog-index", settings));
  const heading = options.tag ? `Tag: ${options.tag}` : options.category ? `Category: ${options.category}` : "Journal";
  let body = `<main class="cf-container" style="padding-block:4rem"><h1 style="font-size:clamp(2rem,5vw,3.5rem)">${escapeHtml(heading)}</h1><section class="cf-blog-index cf-layout-${settings.layout}" data-layout="${settings.layout}" data-columns="${settings.columns}" style="margin-top:2rem">${collection}</section>${posts.length === perPage ? `<nav style="margin-top:2rem"><a class="cf-button" href="/blog/page/${page + 1}">Older posts</a></nav>` : ""}</main>`;

  if (appearance.defaultHeaderComponent) {
    const component = state.components.get(appearance.defaultHeaderComponent);
    if (component) {
      body = `${await resolveTags(state, stripTemplateTokens(component.html, siteUrlValue))}${body}`;
      if (component.css) state.css.push(stripTemplateTokens(component.css));
    }
  }
  if (appearance.defaultFooterComponent) {
    const component = state.components.get(appearance.defaultFooterComponent);
    if (component) {
      body = `${body}${await resolveTags(state, stripTemplateTokens(component.html))}`;
      if (component.css) state.css.push(stripTemplateTokens(component.css));
    }
  }

  const tokens = await designTokens(env);
  const css = await generatePageCss(tokens, body, [appearance.globalCss, ...state.css].join("\n"));
  const canonical = `${options.origin}${options.category ? `/blog/category/${options.category}` : options.tag ? `/blog/tag/${options.tag}` : "/blog"}`;
  return documentShell({
    title: `Journal | ${name}`,
    description: `Latest articles from ${name}.`,
    canonical,
    body,
    css,
    scripts: state.scripts,
    allowScripts: true,
  });
}

export async function renderBlogPost(
  env: Env,
  post: BlogPostRow,
  options: { origin: string; preview?: boolean },
): Promise<string> {
  const state = await stateFor(env, options.origin, false, options.preview ?? false);
  const appearance = await getAppearance(env);
  const name = await siteName(env);
  const siteUrlValue = await siteUrl(env);
  const category = post.category_id
    ? await first<{ name: string; slug: string }>(env.DB, "SELECT name, slug FROM blog_categories WHERE id = ?", post.category_id)
    : null;
  const tags = await all<{ name: string; slug: string }>(
    env.DB,
    `SELECT t.name, t.slug FROM blog_tags t JOIN blog_post_tags pt ON pt.tag_id = t.id WHERE pt.post_id = ?`,
    post.id,
  );
  let body = `<article class="cf-container cf-prose" style="padding-block:4rem"><header><p style="color:var(--cf-primary);font-weight:600">${escapeHtml(category?.name ?? "Journal")}</p><h1 style="font-size:clamp(2.2rem,6vw,4rem)">${escapeHtml(post.title)}</h1><p style="color:var(--cf-muted)">${new Date(post.published_at ?? post.created_at).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}</p></header>${await resolveTags(state, stripTemplateTokens(post.html, siteUrlValue))}<footer style="margin-top:3rem;display:flex;gap:.5rem;flex-wrap:wrap">${tags.map((tag) => `<a href="/blog/tag/${escapeAttribute(tag.slug)}" style="border:1px solid var(--cf-border);border-radius:999px;padding:.35rem .75rem;font-size:.875rem">${escapeHtml(tag.name)}</a>`).join("")}</footer></article>`;

  if (post.include_header && appearance.defaultHeaderComponent) {
    const component = state.components.get(appearance.defaultHeaderComponent);
    if (component) {
      body = `${await resolveTags(state, stripTemplateTokens(component.html, siteUrlValue))}${body}`;
      if (component.css) state.css.push(stripTemplateTokens(component.css));
    }
  }
  if (post.include_footer && appearance.defaultFooterComponent) {
    const component = state.components.get(appearance.defaultFooterComponent);
    if (component) {
      body = `${body}${await resolveTags(state, stripTemplateTokens(component.html, siteUrlValue))}`;
      if (component.css) state.css.push(stripTemplateTokens(component.css));
    }
  }
  if (!post.allow_scripts) body = stripActiveContent(body);
  const tokens = await designTokens(env);
  const css = await generatePageCss(tokens, body, [appearance.globalCss, ...state.css].join("\n"));
  return documentShell({
    title: post.seo_title || `${post.title} | ${name}`,
    description: post.seo_description || post.excerpt,
    canonical: `${options.origin}${post.path}`,
    body,
    css,
    scripts: state.scripts,
    allowScripts: Boolean(post.allow_scripts),
    ...(options.preview ? { noindex: true } : {}),
  });
}

export async function render404(env: Env, origin: string): Promise<string> {
  const custom = await first<PageRow>(env.DB, "SELECT * FROM pages WHERE path = '/404' AND status = 'published'");
  if (custom) {
    const rendered = await renderPageDocument(env, custom, { origin });
    return rendered.html;
  }
  const tokens = await designTokens(env);
  const css = await generatePageCss(tokens, "", "");
  const name = await siteName(env);
  return documentShell({
    title: `Page not found | ${name}`,
    description: "The page you requested could not be found.",
    canonical: `${origin}/404`,
    body: `<main class="cf-container" style="min-height:70vh;display:grid;place-items:center;text-align:center"><div><p style="color:var(--cf-primary);font-weight:700">404</p><h1 style="font-size:clamp(2rem,6vw,4rem)">This page took a wrong turn.</h1><p style="color:var(--cf-muted)">The page you requested does not exist.</p><a class="cf-button" href="/">Back to home</a></div></main>`,
    css,
    scripts: [],
    allowScripts: false,
  });
}

export async function businessContext(env: Env): Promise<Record<string, unknown>> {
  return record(await getBusinessProfile(env));
}

export async function defaultSiteName(env: Env): Promise<string> {
  return getSetting<string>(env, "site_name", "CFPress");
}
