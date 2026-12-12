import type { Env } from "../env";
import type { BlogPostRow, PageRow } from "../../shared/types";
import { HTML_PREFIX } from "../../shared/constants";
import { all, first, getSetting, now, run } from "../db/client";
import { sha256Hex } from "../lib/crypto";
import {
  RenderError,
  render404,
  renderBlogIndex,
  renderBlogPost,
  renderPageDocument,
} from "./render";
import { siteName, siteUrl } from "./settings";

export interface PublishResult {
  path: string;
  version: number;
  hash: string;
  cacheKey: string;
}

export function normalizePath(path: string): string {
  if (!path) return "/";
  let value = path.startsWith("/") ? path : `/${path}`;
  value = value.replace(/\/{2,}/g, "/");
  if (value.length > 1) value = value.replace(/\/$/, "");
  return value || "/";
}

export async function publishPage(
  env: Env,
  pageId: string,
  origin: string,
): Promise<PublishResult> {
  const page = await first<PageRow>(env.DB, "SELECT * FROM pages WHERE id = ?", pageId);
  if (!page) throw new RenderError("Page not found");
  const rendered = await renderPageDocument(env, page, { origin, strict: true });
  const version = page.published_version + 1;
  const cacheKey = `${HTML_PREFIX}${normalizePath(page.path)}:${version}`;
  await env.KV.put(cacheKey, rendered.html, {
    metadata: { hash: rendered.contentHash, path: page.path, version, type: "page" },
  });
  await run(
    env.DB,
    "UPDATE pages SET status = 'published', published_version = ?, published_at = ?, updated_at = ? WHERE id = ?",
    version,
    now(),
    now(),
    page.id,
  );
  await rebuildFeeds(env, origin);
  return { path: page.path, version, hash: rendered.contentHash, cacheKey };
}

export async function publishBlogPost(
  env: Env,
  postId: string,
  origin: string,
): Promise<PublishResult> {
  const post = await first<BlogPostRow>(env.DB, "SELECT * FROM blog_posts WHERE id = ?", postId);
  if (!post) throw new RenderError("Blog post not found");
  const html = await renderBlogPost(env, post, { origin });
  const version = post.published_version + 1;
  const cacheKey = `${HTML_PREFIX}${normalizePath(post.path)}:${version}`;
  const hash = await sha256Hex(html);
  await env.KV.put(cacheKey, html, {
    metadata: { hash, path: post.path, version, type: "blog-post" },
  });
  await run(
    env.DB,
    "UPDATE blog_posts SET status = 'published', published_version = ?, published_at = ?, updated_at = ? WHERE id = ?",
    version,
    now(),
    now(),
    post.id,
  );
  await rebuildFeeds(env, origin);
  return { path: post.path, version, hash, cacheKey };
}

export async function unpublishPage(env: Env, pageId: string): Promise<void> {
  await run(env.DB, "UPDATE pages SET status = 'draft', updated_at = ? WHERE id = ?", now(), pageId);
}

export async function unpublishBlogPost(env: Env, postId: string): Promise<void> {
  await run(env.DB, "UPDATE blog_posts SET status = 'draft', updated_at = ? WHERE id = ?", now(), postId);
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export async function rebuildSitemap(env: Env, origin: string): Promise<string> {
  const base = (await siteUrl(env)) || origin;
  const pages = await all<{ path: string; updated_at: number }>(
    env.DB,
    "SELECT path, updated_at FROM pages WHERE status = 'published' ORDER BY path",
  );
  const posts = await all<{ path: string; updated_at: number }>(
    env.DB,
    "SELECT path, updated_at FROM blog_posts WHERE status = 'published' ORDER BY path",
  );
  const urls = [...pages, ...posts]
    .map(
      (row) =>
        `<url><loc>${xmlEscape(base.replace(/\/$/, "") + row.path)}</loc><lastmod>${new Date(row.updated_at).toISOString()}</lastmod></url>`,
    )
    .join("");
  const xml = `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`;
  await env.KV.put("sitemap.xml", xml, { metadata: { updatedAt: now() } });
  return xml;
}

export async function rebuildRss(env: Env, origin: string): Promise<string> {
  const base = (await siteUrl(env)) || origin;
  const name = await siteName(env);
  const posts = await all<BlogPostRow>(
    env.DB,
    "SELECT * FROM blog_posts WHERE status = 'published' ORDER BY published_at DESC LIMIT 50",
  );
  const items = posts
    .map(
      (post) =>
        `<item><title>${xmlEscape(post.title)}</title><link>${xmlEscape(base.replace(/\/$/, "") + post.path)}</link><guid>${xmlEscape(base.replace(/\/$/, "") + post.path)}</guid><description>${xmlEscape(post.excerpt)}</description><pubDate>${new Date(post.published_at ?? post.created_at).toUTCString()}</pubDate></item>`,
    )
    .join("");
  const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${xmlEscape(name)}</title><link>${xmlEscape(base)}</link><description>${xmlEscape(name)} journal</description><language>en</language>${items}</channel></rss>`;
  await env.KV.put("rss.xml", xml, { metadata: { updatedAt: now() } });
  return xml;
}

export async function rebuildFeeds(env: Env, origin: string): Promise<void> {
  await Promise.all([rebuildSitemap(env, origin), rebuildRss(env, origin)]);
}

/**
 * Published pages and posts are compiled into KV under a versioned cache key.
 * Plugin shortcodes are expanded during that compile, so installing, upgrading,
 * enabling, or removing a plugin changes output that is already cached. Bumping
 * the published version points readers at a fresh cache key; the next request
 * re-renders the page with the current plugin manifests.
 */
export async function invalidatePublishedContent(env: Env): Promise<void> {
  await run(
    env.DB,
    "UPDATE pages SET published_version = published_version + 1 WHERE status = 'published'",
  );
  await run(
    env.DB,
    "UPDATE blog_posts SET published_version = published_version + 1 WHERE status = 'published'",
  );
}

export interface PublicResult {
  html: string;
  status: number;
  headers: Record<string, string>;
  redirect?: string;
}

async function compiledOrRender(
  env: Env,
  input: {
    path: string;
    version: number;
    render: () => Promise<string>;
    type: string;
  },
): Promise<{ html: string; version: number }> {
  const path = normalizePath(input.path);
  const key = `${HTML_PREFIX}${path}:${input.version}`;
  const cached = input.version > 0 ? await env.KV.get(key) : null;
  if (cached) return { html: cached, version: input.version };
  const html = await input.render();
  if (input.version > 0) {
    const hash = await sha256Hex(html);
    await env.KV.put(key, html, { metadata: { hash, path, version: input.version, type: input.type } });
  }
  return { html, version: input.version };
}

export async function resolvePublicPath(env: Env, rawPath: string, origin: string): Promise<PublicResult> {
  const path = normalizePath(decodeURIComponent(rawPath));
  const redirect = await first<{ to_path: string; status_code: number }>(
    env.DB,
    "SELECT to_path, status_code FROM redirects WHERE from_path = ?",
    path,
  );
  if (redirect) {
    return { html: "", status: redirect.status_code, headers: {}, redirect: redirect.to_path };
  }

  if (path === "/sitemap.xml") {
    const cached = await env.KV.get("sitemap.xml");
    const xml = cached ?? (await rebuildSitemap(env, origin));
    return { html: xml, status: 200, headers: { "Content-Type": "application/xml; charset=utf-8" } };
  }
  if (path === "/rss.xml" || path === "/feed.xml") {
    const cached = await env.KV.get("rss.xml");
    const xml = cached ?? (await rebuildRss(env, origin));
    return { html: xml, status: 200, headers: { "Content-Type": "application/rss+xml; charset=utf-8" } };
  }

  const page = await first<PageRow>(env.DB, "SELECT * FROM pages WHERE path = ? AND status = 'published'", path);
  if (page) {
    const rendered = await compiledOrRender(env, {
      path,
      version: page.published_version,
      type: "page",
      render: async () => (await renderPageDocument(env, page, { origin })).html,
    });
    return {
      html: rendered.html,
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ETag: `"v${rendered.version}"`,
        "Cache-Control": "public, max-age=0, must-revalidate",
      },
    };
  }

  const post = await first<BlogPostRow>(
    env.DB,
    "SELECT * FROM blog_posts WHERE path = ? AND status = 'published'",
    path,
  );
  if (post) {
    const rendered = await compiledOrRender(env, {
      path,
      version: post.published_version,
      type: "blog-post",
      render: () => renderBlogPost(env, post, { origin }),
    });
    return {
      html: rendered.html,
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ETag: `"v${rendered.version}"`,
        "Cache-Control": "public, max-age=0, must-revalidate",
      },
    };
  }

  if (path === "/blog" || path.startsWith("/blog/page/")) {
    const pageNumber = Number(path.split("/").pop() ?? "1") || 1;
    return {
      html: await renderBlogIndex(env, { origin, page: pageNumber }),
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=60" },
    };
  }
  const category = path.match(/^\/blog\/category\/([a-z0-9-]+)$/);
  if (category?.[1]) {
    return {
      html: await renderBlogIndex(env, { origin, category: category[1] }),
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=60" },
    };
  }
  const tag = path.match(/^\/blog\/tag\/([a-z0-9-]+)$/);
  if (tag?.[1]) {
    return {
      html: await renderBlogIndex(env, { origin, tag: tag[1] }),
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=60" },
    };
  }

  return {
    html: await render404(env, origin),
    status: 404,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  };
}

export async function publishEverything(env: Env, origin: string): Promise<{ pages: number; posts: number }> {
  const pages = await all<{ id: string }>(env.DB, "SELECT id FROM pages WHERE status = 'published'");
  const posts = await all<{ id: string }>(env.DB, "SELECT id FROM blog_posts WHERE status = 'published'");
  for (const page of pages) await publishPage(env, page.id, origin);
  for (const post of posts) await publishBlogPost(env, post.id, origin);
  await rebuildFeeds(env, origin);
  return { pages: pages.length, posts: posts.length };
}

export async function previewOrigin(env: Env, requestOrigin: string): Promise<string> {
  return (await getSetting<string>(env, "site_url", "")) || requestOrigin;
}
