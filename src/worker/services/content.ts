import type { Env } from "../env";
import type { PageDraft, ComponentDraft, BlogDraft } from "./ai";
import { slugify } from "./ai";
import { RESERVED_PATHS, RESERVED_SLUGS } from "../../shared/constants";
import { first, now, run } from "../db/client";
import { AppError } from "../lib/response";
import { randomId } from "../lib/crypto";

async function exists(db: D1Database, sql: string, ...bindings: unknown[]): Promise<boolean> {
  const row = await first<{ one: number }>(db, sql, ...bindings);
  return Boolean(row);
}

function withSuffix(value: string, attempt: number, separator = "-"): string {
  return attempt <= 1 ? value : `${value}${separator}${attempt}`;
}

/** Ensure a public path is free across pages and posts, never overwriting. */
export async function uniquePublicPath(env: Env, requestedPath: string, slugHint: string): Promise<string> {
  let path = requestedPath.trim() || "/";
  if (!path.startsWith("/")) path = `/${path}`;
  path = `/${path.split("/").filter(Boolean).join("/")}`;
  if (path === "/") path = `/${slugify(slugHint) || "home"}`;
  if (RESERVED_PATHS.has(path)) path = `/${slugify(slugHint) || "page"}`;

  let candidate = path;
  for (let attempt = 1; attempt <= 50; attempt += 1) {
    const taken =
      (await exists(env.DB, "SELECT 1 AS one FROM pages WHERE path = ?", candidate)) ||
      (await exists(env.DB, "SELECT 1 AS one FROM blog_posts WHERE path = ?", candidate));
    if (!taken) return candidate;
    candidate = withSuffix(path, attempt + 1);
  }
  return `${path}-${Date.now().toString(36)}`;
}

export async function uniquePageSlug(env: Env, requested: string, pathHint: string): Promise<string> {
  let slug = slugify(requested) || slugify(pathHint) || "page";
  if (RESERVED_SLUGS.has(slug)) slug = `${slug}-page`;
  let candidate = slug;
  for (let attempt = 1; attempt <= 50; attempt += 1) {
    const taken =
      (await exists(env.DB, "SELECT 1 AS one FROM pages WHERE slug = ?", candidate)) ||
      (await exists(env.DB, "SELECT 1 AS one FROM blog_posts WHERE slug = ?", candidate));
    if (!taken) return candidate;
    candidate = withSuffix(slug, attempt + 1);
  }
  return `${slug}-${Date.now().toString(36)}`;
}

export async function uniqueComponentSlug(env: Env, requested: string): Promise<string> {
  let slug = slugify(requested) || "component";
  if (RESERVED_SLUGS.has(slug)) slug = `${slug}-component`;
  let candidate = slug;
  for (let attempt = 1; attempt <= 50; attempt += 1) {
    if (!(await exists(env.DB, "SELECT 1 AS one FROM components WHERE slug = ?", candidate))) return candidate;
    candidate = withSuffix(slug, attempt + 1);
  }
  return `${slug}-${Date.now().toString(36)}`;
}

export async function uniqueGallerySlug(env: Env, requested: string): Promise<string> {
  let slug = slugify(requested) || "gallery";
  let candidate = slug;
  for (let attempt = 1; attempt <= 50; attempt += 1) {
    if (!(await exists(env.DB, "SELECT 1 AS one FROM galleries WHERE slug = ?", candidate))) return candidate;
    candidate = withSuffix(slug, attempt + 1);
  }
  return `${slug}-${Date.now().toString(36)}`;
}

export async function uniqueMediaSlug(env: Env, requested: string): Promise<string> {
  let slug = slugify(requested) || "image";
  let candidate = slug;
  for (let attempt = 1; attempt <= 50; attempt += 1) {
    if (!(await exists(env.DB, "SELECT 1 AS one FROM media WHERE slug = ?", candidate))) return candidate;
    candidate = withSuffix(slug, attempt + 1);
  }
  return `${slug}-${Date.now().toString(36)}`;
}

export async function createPageDraft(
  env: Env,
  input: PageDraft,
  actorId: string | null,
): Promise<{ id: string; slug: string; path: string; title: string; status: "draft" }> {
  const path = await uniquePublicPath(env, input.path, input.title);
  const slug = await uniquePageSlug(env, input.slug, path);
  const id = randomId("pag");
  const timestamp = now();
  try {
    await run(
      env.DB,
      `INSERT INTO pages
        (id, slug, path, title, html, css, excerpt, seo_title, seo_description, status, template,
         include_header, include_footer, allow_scripts, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'page', 1, 1, 0, ?, ?, ?)`,
      id,
      slug,
      path,
      input.title,
      input.html,
      input.css,
      input.excerpt,
      input.seoTitle,
      input.seoDescription,
      actorId,
      timestamp,
      timestamp,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("UNIQUE")) throw new AppError(409, "path_conflict", "That page path is already in use");
    throw error;
  }
  return { id, slug, path, title: input.title, status: "draft" };
}

export async function createComponentDraft(
  env: Env,
  input: ComponentDraft,
  actorId: string | null,
): Promise<{ id: string; slug: string; name: string; type: string }> {
  const slug = await uniqueComponentSlug(env, input.slug);
  const id = randomId("cmp");
  const timestamp = now();
  try {
    await run(
      env.DB,
      `INSERT INTO components (id, slug, name, type, description, html, css, include_in_ai, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      id,
      slug,
      input.name,
      input.type,
      input.description,
      input.html,
      input.css,
      actorId,
      timestamp,
      timestamp,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("UNIQUE")) throw new AppError(409, "slug_conflict", "That component slug is already in use");
    throw error;
  }
  return { id, slug, name: input.name, type: input.type };
}

export interface BlogDraftInput extends BlogDraft {
  coverMediaId?: string | null;
  categoryId?: string | null;
  tagIds?: string[];
}

export async function createBlogDraft(
  env: Env,
  input: BlogDraftInput,
  actorId: string | null,
): Promise<{ id: string; slug: string; path: string; title: string; status: "draft" }> {
  const path = await uniquePublicPath(env, input.path, input.title);
  const slug = await uniquePageSlug(env, input.slug, path);
  const id = randomId("blg");
  const timestamp = now();
  try {
    await run(
      env.DB,
      `INSERT INTO blog_posts
        (id, slug, path, title, excerpt, html, css, cover_media_id, category_id, author_id, status, seo_title,
         seo_description, allow_scripts, include_header, include_footer, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, 0, 1, 1, ?, ?)`,
      id,
      slug,
      path,
      input.title,
      input.excerpt,
      input.html,
      input.css,
      input.coverMediaId || null,
      input.categoryId || null,
      actorId,
      input.seoTitle,
      input.seoDescription,
      timestamp,
      timestamp,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("UNIQUE")) throw new AppError(409, "path_conflict", "That blog path is already in use");
    throw error;
  }
  for (const tagId of input.tagIds ?? []) {
    await run(env.DB, "INSERT OR IGNORE INTO blog_post_tags (post_id, tag_id) VALUES (?, ?)", id, tagId);
  }
  return { id, slug, path, title: input.title, status: "draft" };
}

export async function ensureCategory(env: Env, name: string, requestedSlug = ""): Promise<string> {
  const slug = slugify(requestedSlug || name) || "category";
  const existing = await first<{ id: string }>(env.DB, "SELECT id FROM blog_categories WHERE slug = ?", slug);
  if (existing) return existing.id;
  const byName = await first<{ id: string }>(env.DB, "SELECT id FROM blog_categories WHERE name = ?", name);
  if (byName) return byName.id;
  const id = randomId("cat");
  const timestamp = now();
  await run(
    env.DB,
    "INSERT INTO blog_categories (id, slug, name, description, created_at, updated_at) VALUES (?, ?, ?, '', ?, ?)",
    id,
    slug,
    name,
    timestamp,
    timestamp,
  );
  return id;
}

export async function ensureTag(env: Env, name: string): Promise<string | null> {
  const clean = name.trim();
  if (!clean) return null;
  const slug = slugify(clean);
  if (!slug) return null;
  const existing = await first<{ id: string }>(env.DB, "SELECT id FROM blog_tags WHERE slug = ?", slug);
  if (existing) return existing.id;
  const id = randomId("tag");
  await run(env.DB, "INSERT INTO blog_tags (id, slug, name, created_at) VALUES (?, ?, ?, ?)", id, slug, clean, now());
  return id;
}

export interface GalleryItemInput {
  mediaId: string;
  caption: string;
  sortOrder: number;
}

export async function createGallery(
  env: Env,
  input: { name: string; slug: string; description: string; layout: string; items: GalleryItemInput[] },
): Promise<{ id: string; slug: string; name: string }> {
  const slug = await uniqueGallerySlug(env, input.slug);
  const id = randomId("gal");
  const timestamp = now();
  const layout = ["grid", "masonry", "carousel", "list"].includes(input.layout) ? input.layout : "grid";
  await run(
    env.DB,
    "INSERT INTO galleries (id, slug, name, description, layout, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id,
    slug,
    input.name,
    input.description,
    layout,
    timestamp,
    timestamp,
  );
  for (const item of input.items) {
    await run(
      env.DB,
      "INSERT INTO gallery_items (id, gallery_id, media_id, caption, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      randomId("gim"),
      id,
      item.mediaId,
      item.caption,
      item.sortOrder,
      now(),
    );
  }
  return { id, slug, name: input.name };
}
