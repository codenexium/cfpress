import type { Context, Hono } from "hono";
import type { AppEnv } from "../env";
import type {
  ActivityRow,
  BlogPostRow,
  ComponentRow,
  GalleryItemRow,
  GalleryRow,
  PageRow,
  PluginRow,
} from "../../shared/types";
import {
  aiConfigSchema,
  appearanceSchema,
  apiKeyInputSchema,
  blogPostInputSchema,
  businessProfileSchema,
  componentInputSchema,
  designTokenSchema,
  emailChangeCancelSchema,
  emailChangeConfirmSchema,
  emailChangeRequestSchema,
  emailConfigSchema,
  galleryInputSchema,
  blogListSettingsSchema,
  collectionStyleRequestSchema,
  collectionStyleSchema,
  imageProviderSettingsSchema,
  pageInputSchema,
  paginationSchema,
  securitySettingsSchema,
  settingsPatchSchema,
  taxonomyInputSchema,
  updateConfigSchema,
} from "../../shared/schemas";
import { API_SCOPES, MAX_REVISIONS, RESERVED_PATHS, RESERVED_SLUGS } from "../../shared/constants";
import { z } from "zod";
import { all, first, getSetting, logActivity, now, run, setSetting } from "../db/client";
import { AppError, fail, ok } from "../lib/response";
import { randomId, randomToken, sha256Hex } from "../lib/crypto";
import { findUserById, requestIp, requireStepUp } from "../services/auth";
import {
  accountViewFrom,
  cancelEmailChange,
  confirmEmailChange,
  requestEmailChange,
} from "../services/account";
import { rateLimit } from "../lib/rate-limit";
import {
  createPagePreview,
  createPostPreview,
} from "../services/preview";
import {
  dryRunRenderBlogList,
  dryRunRenderComponent,
  dryRunRenderGallery,
  dryRunRenderPage,
  dryRunRenderPost,
} from "../services/render";
import {
  publishBlogPost,
  publishPage,
  rebuildFeeds,
  unpublishBlogPost,
  unpublishPage,
} from "../services/publish";
import {
  designTokens,
  getAiConfig,
  getAppearance,
  getBusinessProfile,
  getEmailConfig,
  getImageProviderConfig,
  getSecuritySettings,
  getUpdateConfig,
  siteName,
  siteTagline,
  siteUrl,
} from "../services/settings";
import { recoveryMetadata, replaceRecoveryCodes, remainingRecoveryCodes } from "../services/challenges";
import { sendTestEmail } from "../services/email";
import { encryptSecret } from "../lib/crypto";
import { parseGallerySettings } from "../services/collection-style";
import { generateCollectionDesign } from "../services/collection-design";

function nowIso(value: number | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

function sessionUserId(c: Context<AppEnv>): string {
  const user = c.get("user");
  if (!user || c.get("authMethod") !== "session") {
    throw new AppError(403, "session_required", "Sign in to manage account email");
  }
  return user.id;
}

function pageView(row: PageRow): Record<string, unknown> {
  return {
    id: row.id,
    slug: row.slug,
    path: row.path,
    title: row.title,
    html: row.html,
    css: row.css,
    excerpt: row.excerpt,
    seoTitle: row.seo_title,
    seoDescription: row.seo_description,
    ogImage: row.og_image,
    status: row.status,
    template: row.template,
    includeHeader: Boolean(row.include_header),
    includeFooter: Boolean(row.include_footer),
    allowScripts: Boolean(row.allow_scripts),
    publishedVersion: row.published_version,
    publishedAt: nowIso(row.published_at),
    createdAt: nowIso(row.created_at),
    updatedAt: nowIso(row.updated_at),
  };
}

function componentView(row: ComponentRow): Record<string, unknown> {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    type: row.type,
    description: row.description,
    html: row.html,
    css: row.css,
    includeInAi: Boolean(row.include_in_ai),
    createdAt: nowIso(row.created_at),
    updatedAt: nowIso(row.updated_at),
  };
}

function postView(row: BlogPostRow & { category_name?: string | null }): Record<string, unknown> {
  return {
    id: row.id,
    slug: row.slug,
    path: row.path,
    title: row.title,
    excerpt: row.excerpt,
    html: row.html,
    css: row.css,
    coverMediaId: row.cover_media_id,
    categoryId: row.category_id,
    categoryName: row.category_name ?? null,
    status: row.status,
    seoTitle: row.seo_title,
    seoDescription: row.seo_description,
    includeHeader: Boolean(row.include_header),
    includeFooter: Boolean(row.include_footer),
    allowScripts: Boolean(row.allow_scripts),
    publishedVersion: row.published_version,
    publishedAt: nowIso(row.published_at),
    createdAt: nowIso(row.created_at),
    updatedAt: nowIso(row.updated_at),
  };
}

function galleryView(row: GalleryRow, items: GalleryItemRow[]): Record<string, unknown> {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    layout: row.layout,
    settings: parseGallerySettings(row),
    items: items.map((item) => ({
      id: item.id,
      mediaId: item.media_id,
      caption: item.caption,
      sortOrder: item.sort_order,
    })),
    createdAt: nowIso(row.created_at),
    updatedAt: nowIso(row.updated_at),
  };
}

async function createPageRevision(env: AppEnv["Bindings"], page: PageRow, actorId: string | null): Promise<void> {
  const latest = await first<{ max: number | null }>(
    env.DB,
    "SELECT MAX(revision_number) AS max FROM page_revisions WHERE page_id = ?",
    page.id,
  );
  await run(
    env.DB,
    `INSERT INTO page_revisions
      (id, page_id, title, html, css, seo_title, seo_description, revision_number, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    randomId("rev"),
    page.id,
    page.title,
    page.html,
    page.css,
    page.seo_title,
    page.seo_description,
    (latest?.max ?? 0) + 1,
    actorId,
    now(),
  );
  await run(
    env.DB,
    `DELETE FROM page_revisions WHERE page_id = ? AND id NOT IN (
      SELECT id FROM page_revisions WHERE page_id = ? ORDER BY revision_number DESC LIMIT ?
    )`,
    page.id,
    page.id,
    MAX_REVISIONS,
  );
}

async function createComponentRevision(env: AppEnv["Bindings"], component: ComponentRow, actorId: string | null): Promise<void> {
  const latest = await first<{ max: number | null }>(
    env.DB,
    "SELECT MAX(revision_number) AS max FROM component_revisions WHERE component_id = ?",
    component.id,
  );
  await run(
    env.DB,
    `INSERT INTO component_revisions
      (id, component_id, name, html, css, revision_number, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    randomId("rev"),
    component.id,
    component.name,
    component.html,
    component.css,
    (latest?.max ?? 0) + 1,
    actorId,
    now(),
  );
  await run(
    env.DB,
    `DELETE FROM component_revisions WHERE component_id = ? AND id NOT IN (
      SELECT id FROM component_revisions WHERE component_id = ? ORDER BY revision_number DESC LIMIT ?
    )`,
    component.id,
    component.id,
    MAX_REVISIONS,
  );
}

function assertAllowedPath(path: string, slug: string): void {
  if (RESERVED_PATHS.has(path)) throw new AppError(400, "reserved_path", `${path} is reserved by CFPress`);
  if (RESERVED_SLUGS.has(slug)) throw new AppError(400, "reserved_slug", `${slug} is reserved by CFPress`);
}

const siteSettingsSchema = z.object({
  siteName: z.string().min(1).max(120),
  siteTagline: z.string().max(240).default(""),
  siteDescription: z.string().max(1000).default(""),
  siteUrl: z.string().url().or(z.literal("")).default(""),
});

const designTokensSchema = z.object({
  tokens: z.array(designTokenSchema).max(100),
});

const recoverySchema = z.object({ confirm: z.literal(true) });

export function registerAdminRoutes(app: Hono<AppEnv>): void {
  app.get("/api/admin/dashboard", async (c) => {
    const [pages, posts, components, media, plugins, users, drafts, activity, updateHistory] = await Promise.all([
      first<{ count: number }>(c.env.DB, "SELECT COUNT(*) AS count FROM pages"),
      first<{ count: number }>(c.env.DB, "SELECT COUNT(*) AS count FROM blog_posts"),
      first<{ count: number }>(c.env.DB, "SELECT COUNT(*) AS count FROM components"),
      first<{ count: number }>(c.env.DB, "SELECT COUNT(*) AS count FROM media"),
      first<{ count: number }>(c.env.DB, "SELECT COUNT(*) AS count FROM plugins WHERE status = 'active'"),
      first<{ count: number }>(c.env.DB, "SELECT COUNT(*) AS count FROM users"),
      first<{ count: number }>(
        c.env.DB,
        "SELECT (SELECT COUNT(*) FROM pages WHERE status='draft') + (SELECT COUNT(*) FROM blog_posts WHERE status='draft') AS count",
      ),
      all<ActivityRow>(c.env.DB, "SELECT * FROM activity_log ORDER BY created_at DESC LIMIT 12"),
      all<{ from_version: string; to_version: string; status: string; created_at: number }>(
        c.env.DB,
        "SELECT from_version, to_version, status, created_at FROM update_history ORDER BY created_at DESC LIMIT 3",
      ),
    ]);
    return ok(c, {
      stats: {
        pages: pages?.count ?? 0,
        posts: posts?.count ?? 0,
        components: components?.count ?? 0,
        media: media?.count ?? 0,
        activePlugins: plugins?.count ?? 0,
        users: users?.count ?? 0,
        drafts: drafts?.count ?? 0,
      },
      activity: activity.map((row) => ({
        id: row.id,
        actor: row.actor_email,
        action: row.action,
        entityType: row.entity_type,
        entityId: row.entity_id,
        createdAt: nowIso(row.created_at),
      })),
      updates: updateHistory.map((row) => ({
        fromVersion: row.from_version,
        toVersion: row.to_version,
        status: row.status,
        createdAt: nowIso(row.created_at),
      })),
      site: {
        name: await siteName(c.env),
        tagline: await siteTagline(c.env),
        url: await siteUrl(c.env),
      },
    });
  });

  app.get("/api/admin/activity", async (c) => {
    const query = paginationSchema.parse(c.req.query());
    const rows = await all<ActivityRow>(
      c.env.DB,
      "SELECT * FROM activity_log ORDER BY created_at DESC LIMIT ? OFFSET ?",
      query.perPage,
      (query.page - 1) * query.perPage,
    );
    return ok(c, {
      items: rows.map((row) => ({
        id: row.id,
        actor: row.actor_email,
        action: row.action,
        entityType: row.entity_type,
        entityId: row.entity_id,
        detail: JSON.parse(row.detail),
        ip: row.ip,
        createdAt: nowIso(row.created_at),
      })),
    });
  });

  // Pages
  app.get("/api/admin/pages", async (c) => {
    const query = paginationSchema.extend({ status: z.enum(["draft", "published", ""]).default("") }).parse(c.req.query());
    const filters: string[] = [];
    const bindings: unknown[] = [];
    if (query.q) {
      filters.push("(title LIKE ? OR path LIKE ?)");
      bindings.push(`%${query.q}%`, `%${query.q}%`);
    }
    if (query.status) {
      filters.push("status = ?");
      bindings.push(query.status);
    }
    const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
    const total = await first<{ count: number }>(c.env.DB, `SELECT COUNT(*) AS count FROM pages ${where}`, ...bindings);
    const rows = await all<PageRow>(
      c.env.DB,
      `SELECT * FROM pages ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
      ...bindings,
      query.perPage,
      (query.page - 1) * query.perPage,
    );
    return ok(c, {
      items: rows.map(pageView),
      page: query.page,
      perPage: query.perPage,
      total: total?.count ?? 0,
      totalPages: Math.max(1, Math.ceil((total?.count ?? 0) / query.perPage)),
    });
  });

  app.get("/api/admin/pages/:id", async (c) => {
    const page = await first<PageRow>(c.env.DB, "SELECT * FROM pages WHERE id = ?", c.req.param("id"));
    if (!page) throw new AppError(404, "not_found", "Page not found");
    return ok(c, { page: pageView(page) });
  });

  app.post("/api/admin/pages", async (c) => {
    const input = pageInputSchema.parse(await c.req.json());
    assertAllowedPath(input.path, input.slug);
    const id = randomId("pag");
    const timestamp = now();
    try {
      await run(
        c.env.DB,
        `INSERT INTO pages
          (id, slug, path, title, html, css, excerpt, seo_title, seo_description, og_image, status, template,
           include_header, include_footer, allow_scripts, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.slug,
        input.path,
        input.title,
        input.html,
        input.css,
        input.excerpt,
        input.seoTitle,
        input.seoDescription,
        input.ogImage,
        input.template,
        input.includeHeader ? 1 : 0,
        input.includeFooter ? 1 : 0,
        input.allowScripts ? 1 : 0,
        c.get("user")?.id ?? null,
        timestamp,
        timestamp,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("UNIQUE")) throw new AppError(409, "path_conflict", "That slug or path is already in use");
      throw error;
    }
    const page = await first<PageRow>(c.env.DB, "SELECT * FROM pages WHERE id = ?", id);
    if (!page) throw new AppError(500, "create_failed", "Page could not be created");
    await createPageRevision(c.env, page, c.get("user")?.id ?? null);
    let publishError: string | null = null;
    if (input.status === "published") {
      try {
        await publishPage(c.env, id, new URL(c.req.url).origin);
      } catch (error) {
        publishError = error instanceof Error ? error.message : String(error);
      }
    }
    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "page.create",
      entityType: "page",
      entityId: id,
      detail: { title: input.title, path: input.path },
      ip: requestIp(c),
    });
    const saved = await first<PageRow>(c.env.DB, "SELECT * FROM pages WHERE id = ?", id);
    return ok(c, { page: pageView(saved ?? page), publishError }, 201);
  });

  app.put("/api/admin/pages/:id", async (c) => {
    const input = pageInputSchema.parse(await c.req.json());
    assertAllowedPath(input.path, input.slug);
    const id = c.req.param("id");
    const existing = await first<PageRow>(c.env.DB, "SELECT * FROM pages WHERE id = ?", id);
    if (!existing) throw new AppError(404, "not_found", "Page not found");
    try {
      await run(
        c.env.DB,
        `UPDATE pages SET slug = ?, path = ?, title = ?, html = ?, css = ?, excerpt = ?, seo_title = ?,
         seo_description = ?, og_image = ?, status = ?, template = ?, include_header = ?, include_footer = ?,
         allow_scripts = ?, updated_at = ? WHERE id = ?`,
        input.slug,
        input.path,
        input.title,
        input.html,
        input.css,
        input.excerpt,
        input.seoTitle,
        input.seoDescription,
        input.ogImage,
        input.status,
        input.template,
        input.includeHeader ? 1 : 0,
        input.includeFooter ? 1 : 0,
        input.allowScripts ? 1 : 0,
        now(),
        id,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("UNIQUE")) throw new AppError(409, "path_conflict", "That slug or path is already in use");
      throw error;
    }
    const saved = await first<PageRow>(c.env.DB, "SELECT * FROM pages WHERE id = ?", id);
    if (!saved) throw new AppError(500, "update_failed", "Page could not be updated");
    await createPageRevision(c.env, saved, c.get("user")?.id ?? null);
    let publishError: string | null = null;
    if (input.status === "published") {
      try {
        await publishPage(c.env, id, new URL(c.req.url).origin);
      } catch (error) {
        publishError = error instanceof Error ? error.message : String(error);
      }
    } else {
      await unpublishPage(c.env, id);
    }
    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "page.update",
      entityType: "page",
      entityId: id,
      detail: { title: input.title },
      ip: requestIp(c),
    });
    const final = await first<PageRow>(c.env.DB, "SELECT * FROM pages WHERE id = ?", id);
    return ok(c, { page: pageView(final ?? saved), publishError });
  });

  app.delete("/api/admin/pages/:id", async (c) => {
    const id = c.req.param("id");
    await run(c.env.DB, "DELETE FROM page_revisions WHERE page_id = ?", id);
    await run(c.env.DB, "DELETE FROM pages WHERE id = ?", id);
    await rebuildFeeds(c.env, new URL(c.req.url).origin);
    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "page.delete",
      entityType: "page",
      entityId: id,
      ip: requestIp(c),
    });
    return ok(c, { deleted: true });
  });

  app.post("/api/admin/pages/:id/publish", async (c) => {
    try {
      const result = await publishPage(c.env, c.req.param("id"), new URL(c.req.url).origin);
      await logActivity(c.env, { actorId: c.get("user")?.id ?? null, actorEmail: c.get("user")?.email ?? "system", action: "page.publish", entityType: "page", entityId: c.req.param("id"), ip: requestIp(c) });
      return ok(c, { published: true, ...result });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return fail(c, 422, "publish_failed", message);
    }
  });

  app.post("/api/admin/pages/:id/unpublish", async (c) => {
    await unpublishPage(c.env, c.req.param("id"));
    await rebuildFeeds(c.env, new URL(c.req.url).origin);
    return ok(c, { published: false });
  });

  app.post("/api/admin/pages/:id/preview", async (c) => {
    const url = await createPagePreview(c.env, c.req.param("id"), new URL(c.req.url).origin);
    return ok(c, { url });
  });

  app.post("/api/admin/pages/:id/dry-run", async (c) => {
    const page = await first<PageRow>(c.env.DB, "SELECT * FROM pages WHERE id = ?", c.req.param("id"));
    if (!page) throw new AppError(404, "not_found", "Page not found");
    const result = await dryRunRenderPage(c.env, page, { origin: new URL(c.req.url).origin });
    return ok(c, result);
  });

  app.get("/api/admin/pages/:id/revisions", async (c) => {
    const rows = await all<{
      id: string;
      title: string;
      html: string;
      css: string;
      revision_number: number;
      created_at: number;
    }>(
      c.env.DB,
      "SELECT id, title, html, css, revision_number, created_at FROM page_revisions WHERE page_id = ? ORDER BY revision_number DESC LIMIT ?",
      c.req.param("id"),
      MAX_REVISIONS,
    );
    return ok(c, {
      items: rows.map((row) => ({
        id: row.id,
        title: row.title,
        html: row.html,
        css: row.css,
        revisionNumber: row.revision_number,
        createdAt: nowIso(row.created_at),
      })),
    });
  });

  // Components
  app.get("/api/admin/components", async (c) => {
    const query = paginationSchema.parse(c.req.query());
    const where = query.q ? "WHERE name LIKE ? OR slug LIKE ? OR description LIKE ?" : "";
    const bindings = query.q ? [`%${query.q}%`, `%${query.q}%`, `%${query.q}%`] : [];
    const total = await first<{ count: number }>(c.env.DB, `SELECT COUNT(*) AS count FROM components ${where}`, ...bindings);
    const rows = await all<ComponentRow>(
      c.env.DB,
      `SELECT * FROM components ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
      ...bindings,
      query.perPage,
      (query.page - 1) * query.perPage,
    );
    return ok(c, { items: rows.map(componentView), total: total?.count ?? 0, page: query.page, perPage: query.perPage, totalPages: Math.max(1, Math.ceil((total?.count ?? 0) / query.perPage)) });
  });

  app.get("/api/admin/components/:id", async (c) => {
    const row = await first<ComponentRow>(c.env.DB, "SELECT * FROM components WHERE id = ?", c.req.param("id"));
    if (!row) throw new AppError(404, "not_found", "Component not found");
    return ok(c, { component: componentView(row) });
  });

  app.post("/api/admin/components", async (c) => {
    const input = componentInputSchema.parse(await c.req.json());
    if (RESERVED_SLUGS.has(input.slug)) throw new AppError(400, "reserved_slug", "That component slug is reserved");
    const id = randomId("cmp");
    const timestamp = now();
    try {
      await run(
        c.env.DB,
        `INSERT INTO components (id, slug, name, type, description, html, css, include_in_ai, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.slug,
        input.name,
        input.type,
        input.description,
        input.html,
        input.css,
        input.includeInAi ? 1 : 0,
        c.get("user")?.id ?? null,
        timestamp,
        timestamp,
      );
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE")) throw new AppError(409, "slug_conflict", "That component slug is already in use");
      throw error;
    }
    const row = await first<ComponentRow>(c.env.DB, "SELECT * FROM components WHERE id = ?", id);
    if (!row) throw new AppError(500, "create_failed", "Component could not be created");
    await createComponentRevision(c.env, row, c.get("user")?.id ?? null);
    return ok(c, { component: componentView(row) }, 201);
  });

  app.put("/api/admin/components/:id", async (c) => {
    const input = componentInputSchema.parse(await c.req.json());
    if (RESERVED_SLUGS.has(input.slug)) throw new AppError(400, "reserved_slug", "That component slug is reserved");
    const id = c.req.param("id");
    try {
      await run(
        c.env.DB,
        "UPDATE components SET slug = ?, name = ?, type = ?, description = ?, html = ?, css = ?, include_in_ai = ?, updated_at = ? WHERE id = ?",
        input.slug,
        input.name,
        input.type,
        input.description,
        input.html,
        input.css,
        input.includeInAi ? 1 : 0,
        now(),
        id,
      );
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE")) throw new AppError(409, "slug_conflict", "That component slug is already in use");
      throw error;
    }
    const row = await first<ComponentRow>(c.env.DB, "SELECT * FROM components WHERE id = ?", id);
    if (!row) throw new AppError(404, "not_found", "Component not found");
    await createComponentRevision(c.env, row, c.get("user")?.id ?? null);
    return ok(c, { component: componentView(row) });
  });

  app.delete("/api/admin/components/:id", async (c) => {
    const id = c.req.param("id");
    await run(c.env.DB, "DELETE FROM component_revisions WHERE component_id = ?", id);
    await run(c.env.DB, "DELETE FROM components WHERE id = ?", id);
    return ok(c, { deleted: true });
  });

  app.post("/api/admin/components/:id/dry-run", async (c) => {
    const row = await first<ComponentRow>(c.env.DB, "SELECT * FROM components WHERE id = ?", c.req.param("id"));
    if (!row) throw new AppError(404, "not_found", "Component not found");
    const result = await dryRunRenderComponent(c.env, row, { origin: new URL(c.req.url).origin });
    return ok(c, result);
  });

  // Blog
  app.get("/api/admin/blogs", async (c) => {
    const query = paginationSchema.extend({ status: z.enum(["draft", "published", ""]).default("") }).parse(c.req.query());
    const filters: string[] = [];
    const bindings: unknown[] = [];
    if (query.q) {
      filters.push("(p.title LIKE ? OR p.path LIKE ?)");
      bindings.push(`%${query.q}%`, `%${query.q}%`);
    }
    if (query.status) {
      filters.push("p.status = ?");
      bindings.push(query.status);
    }
    const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
    const total = await first<{ count: number }>(c.env.DB, `SELECT COUNT(*) AS count FROM blog_posts p ${where}`, ...bindings);
    const rows = await all<BlogPostRow & { category_name: string | null }>(
      c.env.DB,
      `SELECT p.*, c.name AS category_name FROM blog_posts p LEFT JOIN blog_categories c ON c.id = p.category_id
       ${where} ORDER BY p.updated_at DESC LIMIT ? OFFSET ?`,
      ...bindings,
      query.perPage,
      (query.page - 1) * query.perPage,
    );
    return ok(c, { items: rows.map(postView), total: total?.count ?? 0, page: query.page, perPage: query.perPage, totalPages: Math.max(1, Math.ceil((total?.count ?? 0) / query.perPage)) });
  });

  app.get("/api/admin/blogs/:id", async (c) => {
    const row = await first<BlogPostRow>(c.env.DB, "SELECT * FROM blog_posts WHERE id = ?", c.req.param("id"));
    if (!row) throw new AppError(404, "not_found", "Blog post not found");
    const tags = await all<{ id: string; name: string; slug: string }>(
      c.env.DB,
      "SELECT t.id, t.name, t.slug FROM blog_tags t JOIN blog_post_tags pt ON pt.tag_id = t.id WHERE pt.post_id = ?",
      row.id,
    );
    return ok(c, { post: postView(row), tags });
  });

  app.post("/api/admin/blogs", async (c) => {
    const input = blogPostInputSchema.parse(await c.req.json());
    assertAllowedPath(input.path, input.slug);
    const id = randomId("blg");
    const timestamp = now();
    try {
      await run(
        c.env.DB,
        `INSERT INTO blog_posts
          (id, slug, path, title, excerpt, html, css, cover_media_id, category_id, author_id, status, seo_title,
           seo_description, allow_scripts, include_header, include_footer, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.slug,
        input.path,
        input.title,
        input.excerpt,
        input.html,
        input.css,
        input.coverMediaId || null,
        input.categoryId || null,
        c.get("user")?.id ?? null,
        input.seoTitle,
        input.seoDescription,
        input.allowScripts ? 1 : 0,
        input.includeHeader ? 1 : 0,
        input.includeFooter ? 1 : 0,
        timestamp,
        timestamp,
      );
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE")) throw new AppError(409, "path_conflict", "That slug or path is already in use");
      throw error;
    }
    await replacePostTags(c.env, id, input.tagIds);
    let publishError: string | null = null;
    if (input.status === "published") {
      try {
        await publishBlogPost(c.env, id, new URL(c.req.url).origin);
      } catch (error) {
        publishError = error instanceof Error ? error.message : String(error);
      }
    }
    const row = await first<BlogPostRow>(c.env.DB, "SELECT * FROM blog_posts WHERE id = ?", id);
    return ok(c, { post: row ? postView(row) : null, publishError }, 201);
  });

  app.put("/api/admin/blogs/:id", async (c) => {
    const input = blogPostInputSchema.parse(await c.req.json());
    assertAllowedPath(input.path, input.slug);
    const id = c.req.param("id");
    try {
      await run(
        c.env.DB,
        `UPDATE blog_posts SET slug = ?, path = ?, title = ?, excerpt = ?, html = ?, css = ?, cover_media_id = ?,
         category_id = ?, status = ?, seo_title = ?, seo_description = ?, allow_scripts = ?, include_header = ?,
         include_footer = ?, updated_at = ? WHERE id = ?`,
        input.slug,
        input.path,
        input.title,
        input.excerpt,
        input.html,
        input.css,
        input.coverMediaId || null,
        input.categoryId || null,
        input.status,
        input.seoTitle,
        input.seoDescription,
        input.allowScripts ? 1 : 0,
        input.includeHeader ? 1 : 0,
        input.includeFooter ? 1 : 0,
        now(),
        id,
      );
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE")) throw new AppError(409, "path_conflict", "That slug or path is already in use");
      throw error;
    }
    await replacePostTags(c.env, id, input.tagIds);
    let publishError: string | null = null;
    if (input.status === "published") {
      try {
        await publishBlogPost(c.env, id, new URL(c.req.url).origin);
      } catch (error) {
        publishError = error instanceof Error ? error.message : String(error);
      }
    } else {
      await unpublishBlogPost(c.env, id);
    }
    const row = await first<BlogPostRow>(c.env.DB, "SELECT * FROM blog_posts WHERE id = ?", id);
    return ok(c, { post: row ? postView(row) : null, publishError });
  });

  app.delete("/api/admin/blogs/:id", async (c) => {
    const id = c.req.param("id");
    await run(c.env.DB, "DELETE FROM blog_post_tags WHERE post_id = ?", id);
    await run(c.env.DB, "DELETE FROM blog_posts WHERE id = ?", id);
    await rebuildFeeds(c.env, new URL(c.req.url).origin);
    return ok(c, { deleted: true });
  });

  app.post("/api/admin/blogs/:id/publish", async (c) => {
    try {
      const result = await publishBlogPost(c.env, c.req.param("id"), new URL(c.req.url).origin);
      return ok(c, { published: true, ...result });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return fail(c, 422, "publish_failed", message);
    }
  });

  app.post("/api/admin/blogs/:id/unpublish", async (c) => {
    await unpublishBlogPost(c.env, c.req.param("id"));
    await rebuildFeeds(c.env, new URL(c.req.url).origin);
    return ok(c, { published: false });
  });

  app.post("/api/admin/blogs/:id/preview", async (c) => {
    return ok(c, { url: await createPostPreview(c.env, c.req.param("id"), new URL(c.req.url).origin) });
  });

  app.post("/api/admin/blogs/:id/dry-run", async (c) => {
    const row = await first<BlogPostRow>(c.env.DB, "SELECT * FROM blog_posts WHERE id = ?", c.req.param("id"));
    if (!row) throw new AppError(404, "not_found", "Blog post not found");
    const result = await dryRunRenderPost(c.env, row, { origin: new URL(c.req.url).origin });
    return ok(c, result);
  });

  app.get("/api/admin/categories", async (c) => {
    const rows = await all<{ id: string; slug: string; name: string; description: string }>(
      c.env.DB,
      "SELECT id, slug, name, description FROM blog_categories ORDER BY name",
    );
    return ok(c, { items: rows });
  });

  app.post("/api/admin/categories", async (c) => {
    const input = taxonomyInputSchema.parse(await c.req.json());
    const id = randomId("cat");
    try {
      await run(c.env.DB, "INSERT INTO blog_categories (id, slug, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", id, input.slug, input.name, input.description, now(), now());
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE")) throw new AppError(409, "slug_conflict", "That category slug already exists");
      throw error;
    }
    return ok(c, { id, ...input }, 201);
  });

  app.put("/api/admin/categories/:id", async (c) => {
    const input = taxonomyInputSchema.parse(await c.req.json());
    await run(c.env.DB, "UPDATE blog_categories SET slug = ?, name = ?, description = ?, updated_at = ? WHERE id = ?", input.slug, input.name, input.description, now(), c.req.param("id"));
    return ok(c, { updated: true });
  });

  app.delete("/api/admin/categories/:id", async (c) => {
    await run(c.env.DB, "UPDATE blog_posts SET category_id = NULL WHERE category_id = ?", c.req.param("id"));
    await run(c.env.DB, "DELETE FROM blog_categories WHERE id = ?", c.req.param("id"));
    return ok(c, { deleted: true });
  });

  app.get("/api/admin/tags", async (c) => {
    const rows = await all<{ id: string; slug: string; name: string }>(c.env.DB, "SELECT id, slug, name FROM blog_tags ORDER BY name");
    return ok(c, { items: rows });
  });

  app.post("/api/admin/tags", async (c) => {
    const input = taxonomyInputSchema.parse(await c.req.json());
    const id = randomId("tag");
    try {
      await run(c.env.DB, "INSERT INTO blog_tags (id, slug, name, created_at) VALUES (?, ?, ?, ?)", id, input.slug, input.name, now());
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE")) throw new AppError(409, "slug_conflict", "That tag slug already exists");
      throw error;
    }
    return ok(c, { id, slug: input.slug, name: input.name }, 201);
  });

  app.delete("/api/admin/tags/:id", async (c) => {
    await run(c.env.DB, "DELETE FROM blog_post_tags WHERE tag_id = ?", c.req.param("id"));
    await run(c.env.DB, "DELETE FROM blog_tags WHERE id = ?", c.req.param("id"));
    return ok(c, { deleted: true });
  });

  // Galleries
  app.get("/api/admin/galleries", async (c) => {
    const rows = await all<GalleryRow>(c.env.DB, "SELECT * FROM galleries ORDER BY updated_at DESC");
    const galleries: Record<string, unknown>[] = [];
    for (const row of rows) {
      const items = await all<GalleryItemRow>(c.env.DB, "SELECT * FROM gallery_items WHERE gallery_id = ? ORDER BY sort_order", row.id);
      galleries.push(galleryView(row, items));
    }
    return ok(c, { items: galleries });
  });

  app.get("/api/admin/galleries/:id", async (c) => {
    const row = await first<GalleryRow>(c.env.DB, "SELECT * FROM galleries WHERE id = ?", c.req.param("id"));
    if (!row) throw new AppError(404, "not_found", "Gallery not found");
    const items = await all<GalleryItemRow>(c.env.DB, "SELECT * FROM gallery_items WHERE gallery_id = ? ORDER BY sort_order", row.id);
    return ok(c, { gallery: galleryView(row, items) });
  });

  app.post("/api/admin/galleries/:id/dry-run", async (c) => {
    const row = await first<GalleryRow>(c.env.DB, "SELECT * FROM galleries WHERE id = ?", c.req.param("id"));
    if (!row) throw new AppError(404, "not_found", "Gallery not found");
    const body = await c.req.json().catch(() => ({}));
    const override = body && typeof body === "object" && body.settings
      ? collectionStyleSchema.parse({ ...parseGallerySettings(row), ...body.settings })
      : undefined;
    const result = await dryRunRenderGallery(c.env, row, {
      origin: new URL(c.req.url).origin,
      ...(override ? { settings: override } : {}),
    });
    return ok(c, result);
  });

  app.post("/api/admin/galleries", async (c) => {
    const input = galleryInputSchema.parse(await c.req.json());
    const settings = collectionStyleSchema.parse({
      ...(input.settings ?? {}),
      ...(input.layout && !input.settings?.layout ? { layout: input.layout } : {}),
    });
    const id = randomId("gal");
    try {
      await run(c.env.DB, "INSERT INTO galleries (id, slug, name, description, layout, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, input.slug, input.name, input.description, settings.layout, JSON.stringify(settings), now(), now());
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE")) throw new AppError(409, "slug_conflict", "That gallery slug already exists");
      throw error;
    }
    await replaceGalleryItems(c.env, id, input.items);
    return ok(c, { id, slug: input.slug }, 201);
  });

  app.put("/api/admin/galleries/:id", async (c) => {
    const input = galleryInputSchema.parse(await c.req.json());
    const id = c.req.param("id");
    const settings = collectionStyleSchema.parse({
      ...(input.settings ?? {}),
      ...(input.layout && !input.settings?.layout ? { layout: input.layout } : {}),
    });
    await run(c.env.DB, "UPDATE galleries SET slug = ?, name = ?, description = ?, layout = ?, settings = ?, updated_at = ? WHERE id = ?", input.slug, input.name, input.description, settings.layout, JSON.stringify(settings), now(), id);
    await replaceGalleryItems(c.env, id, input.items);
    return ok(c, { updated: true });
  });

  app.delete("/api/admin/galleries/:id", async (c) => {
    const id = c.req.param("id");
    await run(c.env.DB, "DELETE FROM gallery_items WHERE gallery_id = ?", id);
    await run(c.env.DB, "DELETE FROM galleries WHERE id = ?", id);
    return ok(c, { deleted: true });
  });

  // Blog list design (the {{blog-list}} shortcode and the /blog index)
  app.get("/api/admin/blog-list", async (c) => {
    const settings = blogListSettingsSchema.parse(await getSetting<unknown>(c.env, "blog_list", {}));
    return ok(c, { settings });
  });

  app.put("/api/admin/blog-list", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const incoming = body && typeof body === "object" && body.settings ? body.settings : body;
    const current = blogListSettingsSchema.parse(await getSetting<unknown>(c.env, "blog_list", {}));
    const settings = blogListSettingsSchema.parse({ ...current, ...(incoming ?? {}) });
    await setSetting(c.env, "blog_list", settings);
    return ok(c, { settings });
  });

  app.post("/api/admin/blog-list/preview", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const current = blogListSettingsSchema.parse(await getSetting<unknown>(c.env, "blog_list", {}));
    const incoming = body && typeof body === "object" && body.settings ? body.settings : body;
    const settings = incoming
      ? blogListSettingsSchema.parse({ ...current, ...incoming })
      : undefined;
    const result = await dryRunRenderBlogList(c.env, {
      origin: new URL(c.req.url).origin,
      ...(settings ? { settings } : {}),
    });
    return ok(c, result);
  });

  // AI design generation for galleries and the blog list
  app.post("/api/admin/style/ai", async (c) => {
    const input = collectionStyleRequestSchema.parse(await c.req.json());
    const result = await generateCollectionDesign(c.env, input);
    return ok(c, result);
  });

  // Appearance and tokens
  app.get("/api/admin/appearance", async (c) => {
    const tokens = await designTokens(c.env);
    const appearance = await getAppearance(c.env);
    return ok(c, {
      tokens,
      appearance,
      components: await all<ComponentRow>(c.env.DB, "SELECT id, slug, name, type FROM components ORDER BY name"),
    });
  });

  app.put("/api/admin/appearance", async (c) => {
    const appearance = appearanceSchema.parse(await c.req.json());
    await setSetting(c.env, "appearance", appearance);
    await setSetting(c.env, "default_header_component", appearance.defaultHeaderComponent);
    await setSetting(c.env, "default_footer_component", appearance.defaultFooterComponent);
    return ok(c, { appearance });
  });

  app.put("/api/admin/design-tokens", async (c) => {
    const input = designTokensSchema.parse(await c.req.json());
    for (const token of input.tokens) {
      await run(
        c.env.DB,
        `INSERT INTO design_tokens (id, token_key, value, category, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(token_key) DO UPDATE SET value = excluded.value, category = excluded.category, updated_at = excluded.updated_at`,
        randomId("tok"),
        token.tokenKey,
        token.value,
        token.category,
        now(),
      );
    }
    return ok(c, { tokens: await designTokens(c.env) });
  });

  app.delete("/api/admin/design-tokens/:key", async (c) => {
    await run(c.env.DB, "DELETE FROM design_tokens WHERE token_key = ?", c.req.param("key"));
    return ok(c, { deleted: true });
  });

  // Settings
  app.get("/api/admin/settings", async (c) => {
    const userId = c.get("user")?.id ?? "";
    const [business, email, ai, update, security, appearance, tokens, imageProviders, recoveryRemaining, recoveryMeta, passkeys, user] = await Promise.all([
      getBusinessProfile(c.env),
      getEmailConfig(c.env),
      getAiConfig(c.env),
      getUpdateConfig(c.env),
      getSecuritySettings(c.env),
      getAppearance(c.env),
      designTokens(c.env),
      getImageProviderConfig(c.env),
      remainingRecoveryCodes(c.env, userId),
      recoveryMetadata(c.env),
      all<{ id: string; name: string; created_at: number; last_used_at: number | null; registered_ip: string }>(
        c.env.DB,
        `SELECT id, name, created_at, last_used_at, registered_ip
         FROM webauthn_credentials WHERE user_id = ? ORDER BY created_at DESC`,
        userId,
      ),
      findUserById(c.env, userId),
    ]);
    return ok(c, {
      site: {
        name: await siteName(c.env),
        tagline: await siteTagline(c.env),
        description: await getSetting<string>(c.env, "site_description", ""),
        url: await siteUrl(c.env),
      },
      business,
      email: { ...email, apiKey: email.apiKey ? "••••••••" : "", smtpPassword: email.smtpPassword ? "••••••••" : "" },
      ai: { ...ai, apiKey: ai.apiKey ? "••••••••" : "" },
      update: {
        ...update,
        cloudflareApiToken: update.cloudflareApiToken ? "••••••••" : "",
      },
      security,
      account: user
        ? accountViewFrom(c.env, user, email, new URL(c.req.url).hostname)
        : null,
      appearance,
      tokens,
      imageProviders: {
        unsplash: { enabled: imageProviders.unsplash.enabled, apiKey: imageProviders.unsplash.apiKey ? "••••••••" : "" },
        pexels: { enabled: imageProviders.pexels.enabled, apiKey: imageProviders.pexels.apiKey ? "••••••••" : "" },
        pixabay: { enabled: imageProviders.pixabay.enabled, apiKey: imageProviders.pixabay.apiKey ? "••••••••" : "" },
      },
      recoveryRemaining,
      recoveryMeta,
      passkeys: passkeys.map((passkey) => ({
        id: passkey.id,
        name: passkey.name || "Passkey",
        createdAt: passkey.created_at,
        lastUsedAt: passkey.last_used_at,
        ip: passkey.registered_ip,
      })),
      capabilities: { ai: Boolean(c.env.AI), email: Boolean(c.env.EMAIL), marketplace: c.env.MARKETPLACE_BASE_URL ?? "https://codenexium.com" },
    });
  });

  app.put("/api/admin/settings/site", async (c) => {
    const input = siteSettingsSchema.parse(await c.req.json());
    await Promise.all([
      setSetting(c.env, "site_name", input.siteName),
      setSetting(c.env, "site_tagline", input.siteTagline),
      setSetting(c.env, "site_description", input.siteDescription),
      setSetting(c.env, "site_url", input.siteUrl.replace(/\/$/, "")),
    ]);
    if (input.siteUrl) {
      try {
        await setSetting(c.env, "canonical_host", new URL(input.siteUrl).host);
      } catch {
        // URL validity is enforced by the schema.
      }
    }
    return ok(c, { saved: true });
  });

  app.put("/api/admin/settings/business", async (c) => {
    const profile = businessProfileSchema.parse(await c.req.json());
    await setSetting(c.env, "business_profile", profile);
    return ok(c, { business: profile });
  });

  app.put("/api/admin/settings/email", async (c) => {
    const input = emailConfigSchema.parse(await c.req.json());
    const existing = await getEmailConfig(c.env);
    if (input.apiKey && input.apiKey !== "••••••••") input.apiKey = await encryptSecret(c.env, input.apiKey);
    else input.apiKey = existing.apiKey;
    if (input.smtpPassword && input.smtpPassword !== "••••••••") input.smtpPassword = await encryptSecret(c.env, input.smtpPassword);
    else input.smtpPassword = existing.smtpPassword;
    await setSetting(c.env, "email_config", input);
    return ok(c, { email: { ...input, apiKey: input.apiKey ? "••••••••" : "", smtpPassword: input.smtpPassword ? "••••••••" : "" } });
  });

  app.post("/api/admin/settings/email/test", async (c) => {
    const body = z.object({ to: z.string().email() }).parse(await c.req.json());
    const result = await sendTestEmail(c.env, body.to);
    if (!result.ok) throw new AppError(502, "email_failed", result.error ?? "Email delivery failed");
    return ok(c, result);
  });

  app.get("/api/admin/email-logs", async (c) => {
    const rows = await all<{ id: string; to_email: string; subject: string; provider: string; status: string; error: string; created_at: number }>(
      c.env.DB,
      "SELECT id, to_email, subject, provider, status, error, created_at FROM email_logs ORDER BY created_at DESC LIMIT 50",
    );
    return ok(c, {
      items: rows.map((row) => ({
        id: row.id,
        to: row.to_email,
        subject: row.subject,
        provider: row.provider,
        status: row.status,
        error: row.error,
        createdAt: nowIso(row.created_at),
      })),
    });
  });

  app.put("/api/admin/settings/ai", async (c) => {
    const input = aiConfigSchema.parse(await c.req.json());
    const existing = await getAiConfig(c.env);
    if (input.apiKey && input.apiKey !== "••••••••") input.apiKey = await encryptSecret(c.env, input.apiKey);
    else input.apiKey = existing.apiKey;
    await setSetting(c.env, "ai_config", input);
    return ok(c, { ai: { ...input, apiKey: input.apiKey ? "••••••••" : "" } });
  });

  app.put("/api/admin/settings/update", async (c) => {
    const input = updateConfigSchema.parse(await c.req.json());
    const existing = await getUpdateConfig(c.env);
    if (input.cloudflareApiToken && input.cloudflareApiToken !== "••••••••") input.cloudflareApiToken = await encryptSecret(c.env, input.cloudflareApiToken);
    else input.cloudflareApiToken = existing.cloudflareApiToken;
    await setSetting(c.env, "update_config", input);
    return ok(c, { update: { ...input, cloudflareApiToken: input.cloudflareApiToken ? "••••••••" : "" } });
  });

  app.put("/api/admin/settings/security", async (c) => {
    requireStepUp(c);
    const input = securitySettingsSchema.parse(await c.req.json());
    await setSetting(c.env, "security", input);
    await setSetting(c.env, "canonical_host", input.canonicalHost);
    return ok(c, { security: input });
  });

  // Account email: changing either address requires a code sent to the
  // previous address and a code sent to the new one.
  app.post("/api/admin/account/email/request", async (c) => {
    const userId = sessionUserId(c);
    const input = emailChangeRequestSchema.parse(await c.req.json());
    const limit = await rateLimit(
      c.env,
      `account-email-request:${userId}:${requestIp(c)}`,
      5,
      15 * 60,
    );
    if (!limit.allowed) {
      throw new AppError(429, "rate_limited", `Try again in ${limit.retryAfter} seconds`);
    }
    return ok(c, await requestEmailChange(c, userId, input));
  });

  app.post("/api/admin/account/email/confirm", async (c) => {
    const userId = sessionUserId(c);
    const input = emailChangeConfirmSchema.parse(await c.req.json());
    const limit = await rateLimit(c.env, `account-email-confirm:${userId}`, 10, 10 * 60);
    if (!limit.allowed) {
      throw new AppError(429, "rate_limited", "Too many attempts. Start the change again.");
    }
    return ok(c, await confirmEmailChange(c, userId, input));
  });

  app.post("/api/admin/account/email/cancel", async (c) => {
    const userId = sessionUserId(c);
    const input = emailChangeCancelSchema.parse(await c.req.json());
    return ok(c, { cancelled: await cancelEmailChange(c.env, userId, input.requestId) });
  });

  app.get("/api/admin/settings/image-providers", async (c) => {
    const config = await getImageProviderConfig(c.env);
    return ok(c, {
      unsplash: { ...config.unsplash, apiKey: config.unsplash.apiKey ? "••••••••" : "" },
      pexels: { ...config.pexels, apiKey: config.pexels.apiKey ? "••••••••" : "" },
      pixabay: { ...config.pixabay, apiKey: config.pixabay.apiKey ? "••••••••" : "" },
    });
  });

  app.put("/api/admin/settings/image-providers", async (c) => {
    const input = imageProviderSettingsSchema.parse(await c.req.json());
    const existing = await getImageProviderConfig(c.env);
    const merged = {
      unsplash: { ...existing.unsplash, ...input.unsplash },
      pexels: { ...existing.pexels, ...input.pexels },
      pixabay: { ...existing.pixabay, ...input.pixabay },
    };
    await setSetting(c.env, "image_providers", merged);
    return ok(c, {
      imageProviders: {
        unsplash: { ...merged.unsplash, apiKey: merged.unsplash.apiKey ? "••••••••" : "" },
        pexels: { ...merged.pexels, apiKey: merged.pexels.apiKey ? "••••••••" : "" },
        pixabay: { ...merged.pixabay, apiKey: merged.pixabay.apiKey ? "••••••••" : "" },
      },
    });
  });

  app.patch("/api/admin/settings", async (c) => {
    const input = settingsPatchSchema.parse(await c.req.json());
    await setSetting(c.env, input.key, input.value);
    return ok(c, { saved: true });
  });

  app.post("/api/admin/recovery-codes", async (c) => {
    requireStepUp(c);
    recoverySchema.parse(await c.req.json());
    const user = c.get("user");
    if (!user) throw new AppError(401, "unauthorized", "Authentication required");
    const codes = await replaceRecoveryCodes(c.env, user.id, requestIp(c));
    await logActivity(c.env, {
      actorId: user.id,
      actorEmail: user.email,
      action: "auth.recovery.regenerate",
      entityType: "user",
      entityId: user.id,
      ip: requestIp(c),
    });
    return ok(c, { codes, warning: "These codes will not be shown again. Store them somewhere safe." });
  });

  // API keys. Key management is owner-session only; this route is never
  // reachable with a bearer key (see admin-access.ts), so a leaked automation
  // key cannot mint a stronger key or rotate credentials.
  app.get("/api/admin/api-keys", async (c) => {
    const rows = await all<{ id: string; name: string; key_prefix: string; scopes: string; last_used_at: number | null; revoked_at: number | null; expires_at: number | null; created_at: number }>(
      c.env.DB,
      "SELECT id, name, key_prefix, scopes, last_used_at, revoked_at, expires_at, created_at FROM api_keys ORDER BY created_at DESC",
    );
    return ok(c, {
      items: rows.map((row) => ({
        id: row.id,
        name: row.name,
        prefix: row.key_prefix,
        scopes: JSON.parse(row.scopes),
        lastUsedAt: nowIso(row.last_used_at),
        revoked: Boolean(row.revoked_at),
        expiresAt: nowIso(row.expires_at),
        createdAt: nowIso(row.created_at),
      })),
      availableScopes: API_SCOPES,
    });
  });

  app.post("/api/admin/api-keys", async (c) => {
    requireStepUp(c);
    const input = apiKeyInputSchema.parse(await c.req.json());
    const owner = c.get("user");
    if (!owner || c.get("authMethod") !== "session") {
      throw new AppError(403, "session_required", "Sign in to create API keys");
    }
    const raw = `cfp_${randomToken(32)}`;
    const id = randomId("key");
    const prefix = raw.slice(0, 12);
    const createdAt = now();
    const expiresAt = input.expiresInDays ? createdAt + input.expiresInDays * 24 * 60 * 60 * 1000 : null;
    await run(
      c.env.DB,
      `INSERT INTO api_keys (id, name, key_prefix, key_hash, scopes, user_id, created_by, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.name,
      prefix,
      await sha256Hex(raw),
      JSON.stringify(input.scopes),
      owner.id,
      owner.id,
      expiresAt,
      createdAt,
    );
    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "api_key.create",
      entityType: "api_key",
      entityId: id,
      detail: { name: input.name, scopes: input.scopes },
      ip: requestIp(c),
    });
    return ok(c, {
      id,
      name: input.name,
      key: raw,
      prefix,
      scopes: input.scopes,
      expiresAt: nowIso(expiresAt),
    }, 201);
  });

  app.delete("/api/admin/api-keys/:id", async (c) => {
    requireStepUp(c);
    const owner = c.get("user");
    if (!owner || c.get("authMethod") !== "session") {
      throw new AppError(403, "session_required", "Sign in to revoke API keys");
    }
    const result = await run(
      c.env.DB,
      "UPDATE api_keys SET revoked_at = ? WHERE id = ? AND (user_id = ? OR user_id IS NULL)",
      now(),
      c.req.param("id"),
      owner.id,
    );
    if (!(result.meta.changes ?? 0)) throw new AppError(404, "not_found", "API key not found");
    await logActivity(c.env, {
      actorId: owner.id,
      actorEmail: owner.email,
      action: "api_key.revoke",
      entityType: "api_key",
      entityId: c.req.param("id"),
      ip: requestIp(c),
    });
    return ok(c, { revoked: true });
  });

  app.get("/api/admin/plugins-nav", async (c) => {
    const rows = await all<PluginRow>(c.env.DB, "SELECT * FROM plugins WHERE status = 'active' ORDER BY installed_at");
    const nav: Array<{ slug: string; label: string; icon: string; route: string }> = [];
    for (const row of rows) {
      const manifest = JSON.parse(row.manifest_json) as { sidebarMenu?: Array<{ label: string; icon?: string; route: string }> };
      for (const item of manifest.sidebarMenu ?? []) {
        nav.push({ slug: row.slug, label: item.label, icon: item.icon ?? "puzzle", route: item.route });
      }
    }
    return ok(c, { items: nav });
  });
}

async function replacePostTags(env: AppEnv["Bindings"], postId: string, tagIds: string[]): Promise<void> {
  await run(env.DB, "DELETE FROM blog_post_tags WHERE post_id = ?", postId);
  for (const tagId of [...new Set(tagIds)]) {
    await run(env.DB, "INSERT OR IGNORE INTO blog_post_tags (post_id, tag_id) VALUES (?, ?)", postId, tagId);
  }
}

async function replaceGalleryItems(
  env: AppEnv["Bindings"],
  galleryId: string,
  items: Array<{ mediaId: string; caption: string; sortOrder: number }>,
): Promise<void> {
  await run(env.DB, "DELETE FROM gallery_items WHERE gallery_id = ?", galleryId);
  for (const item of items) {
    await run(
      env.DB,
      "INSERT INTO gallery_items (id, gallery_id, media_id, caption, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      randomId("gim"),
      galleryId,
      item.mediaId,
      item.caption,
      item.sortOrder,
      now(),
    );
  }
}
