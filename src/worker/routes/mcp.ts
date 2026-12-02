import type { Context, Hono } from "hono";
import type { AppEnv, Env } from "../env";
import type { BlogPostRow, ComponentRow, PageRow } from "../../shared/types";
import { MAX_MCP_BODY_BYTES, RESERVED_PATHS, RESERVED_SLUGS } from "../../shared/constants";
import { AppError } from "../lib/response";
import { all, first, logActivity, now, run } from "../db/client";
import { randomId } from "../lib/crypto";
import { verifyApiKey } from "../services/auth";
import { generateArtifact, siteContext, slugify } from "../services/ai";
import { publishPage, publishBlogPost } from "../services/publish";
import { siteUrl } from "../services/settings";

interface McpIdentity {
  userId: string;
  scopes: string[];
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface McpTool {
  name: string;
  description: string;
  scope: string;
  inputSchema: Record<string, unknown>;
}

const tools: McpTool[] = [
  {
    name: "get_site_context",
    description:
      "Return the site's business profile, design tokens, reusable components, media inventory, and installed plugins with AI instructions.",
    scope: "content:read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_pages",
    description: "List pages with id, slug, path, title, status, and timestamps.",
    scope: "content:read",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Optional title/path search" },
        status: { type: "string", enum: ["draft", "published", ""] },
        limit: { type: "number", minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_page",
    description: "Read a page by id, slug, or path. Returns HTML and CSS.",
    scope: "content:read",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, slug: { type: "string" }, path: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "create_page",
    description:
      "Create a page. New pages are drafts unless status is published. Component and media tags are resolved when published.",
    scope: "content:write",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        slug: { type: "string" },
        path: { type: "string" },
        html: { type: "string" },
        css: { type: "string" },
        excerpt: { type: "string" },
        seoTitle: { type: "string" },
        seoDescription: { type: "string" },
        status: { type: "string", enum: ["draft", "published"] },
        includeHeader: { type: "boolean" },
        includeFooter: { type: "boolean" },
        allowScripts: { type: "boolean" },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "update_page",
    description: "Update an existing page by id. Republished automatically when the page is published.",
    scope: "content:write",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        slug: { type: "string" },
        path: { type: "string" },
        html: { type: "string" },
        css: { type: "string" },
        excerpt: { type: "string" },
        seoTitle: { type: "string" },
        seoDescription: { type: "string" },
        status: { type: "string", enum: ["draft", "published"] },
        includeHeader: { type: "boolean" },
        includeFooter: { type: "boolean" },
        allowScripts: { type: "boolean" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "publish_page",
    description: "Publish a page by id, compiling HTML/CSS and rebuilding feeds.",
    scope: "content:write",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
  },
  {
    name: "list_components",
    description: "List reusable components available for {{component:slug}} tags.",
    scope: "content:read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_component",
    description: "Read a reusable component by slug.",
    scope: "content:read",
    inputSchema: { type: "object", properties: { slug: { type: "string" } }, required: ["slug"], additionalProperties: false },
  },
  {
    name: "create_component",
    description: "Create a reusable component (header, footer, section, CTA, etc.).",
    scope: "content:write",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        slug: { type: "string" },
        type: {
          type: "string",
          enum: ["header", "footer", "sidebar", "section", "carousel", "breadcrumb", "cta", "custom"],
        },
        description: { type: "string" },
        html: { type: "string" },
        css: { type: "string" },
      },
      required: ["name", "html"],
      additionalProperties: false,
    },
  },
  {
    name: "update_component",
    description: "Update an existing reusable component by slug.",
    scope: "content:write",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string" },
        name: { type: "string" },
        html: { type: "string" },
        css: { type: "string" },
        description: { type: "string" },
      },
      required: ["slug"],
      additionalProperties: false,
    },
  },
  {
    name: "list_media",
    description: "List media with slug, alt text, AI description, dimensions, and public URLs.",
    scope: "media:read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_plugins",
    description: "List installed plugins with manifests and shortcode names.",
    scope: "plugins:read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_blog_posts",
    description: "List blog posts with id, slug, path, title, status, and timestamps.",
    scope: "content:read",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["draft", "published", ""] },
        limit: { type: "number", minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "create_blog_post",
    description: "Create a blog post draft.",
    scope: "content:write",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        slug: { type: "string" },
        path: { type: "string" },
        excerpt: { type: "string" },
        html: { type: "string" },
        css: { type: "string" },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "publish_blog_post",
    description: "Publish a blog post by id, compiling HTML/CSS and rebuilding feeds.",
    scope: "content:write",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
  },
  {
    name: "generate_content",
    description:
      "Ask the configured AI provider to generate a page, component, blog post, plugin manifest, or alt text. Returns the artifact without publishing it.",
    scope: "ai:generate",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["page", "component", "content", "plugin", "alt-text"] },
        prompt: { type: "string" },
        context: { type: "object" },
      },
      required: ["kind", "prompt"],
      additionalProperties: false,
    },
  },
];

function args(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function requireText(value: unknown, field: string): string {
  const result = text(value).trim();
  if (!result) throw new AppError(400, "invalid_arguments", `Missing required argument: ${field}`);
  return result;
}

function assertAllowedPath(path: string, slug: string): void {
  if (RESERVED_PATHS.has(path)) throw new AppError(409, "reserved_path", `${path} is reserved by CFPress`);
  if (RESERVED_SLUGS.has(slug)) throw new AppError(409, "reserved_slug", `${slug} is reserved by CFPress`);
}

function pageView(row: PageRow): Record<string, unknown> {
  return {
    id: row.id,
    slug: row.slug,
    path: row.path,
    title: row.title,
    status: row.status,
    publishedVersion: row.published_version,
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function componentView(row: ComponentRow): Record<string, unknown> {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    type: row.type,
    description: row.description,
    includeInAi: Boolean(row.include_in_ai),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

async function authenticate(c: Context<AppEnv>): Promise<McpIdentity> {
  const authorization = c.req.header("authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) {
    throw new AppError(401, "unauthorized", "MCP requires an API key with the appropriate scopes");
  }
  const verified = await verifyApiKey(c.env, authorization.slice(7).trim());
  if (!verified) throw new AppError(401, "invalid_api_key", "Invalid or revoked API key");
  return { userId: verified.user.id, scopes: verified.scopes };
}

function requireScope(identity: McpIdentity, scope: string): void {
  if (!identity.scopes.includes(scope)) {
    throw new AppError(403, "missing_scope", `This API key is missing the ${scope} scope`);
  }
}

async function getPage(env: Env, input: Record<string, unknown>): Promise<PageRow> {
  const id = text(input.id);
  const slug = text(input.slug);
  const path = text(input.path);
  const page = id
    ? await first<PageRow>(env.DB, "SELECT * FROM pages WHERE id = ?", id)
    : slug
      ? await first<PageRow>(env.DB, "SELECT * FROM pages WHERE slug = ?", slug)
      : path
        ? await first<PageRow>(env.DB, "SELECT * FROM pages WHERE path = ?", path)
        : null;
  if (!page) throw new AppError(404, "not_found", "Page not found");
  return page;
}

async function callTool(
  c: Context<AppEnv>,
  identity: McpIdentity,
  name: string,
  input: Record<string, unknown>,
): Promise<{ text: string; isError?: boolean }> {
  const origin = (await siteUrl(c.env)) || new URL(c.req.url).origin;

  switch (name) {
    case "get_site_context":
      return { text: JSON.stringify(await siteContext(c.env), null, 2) };

    case "list_pages": {
      const q = text(input.q);
      const status = text(input.status);
      const limit = Math.min(100, Math.max(1, num(input.limit, 30)));
      const filters: string[] = [];
      const bindings: unknown[] = [];
      if (q) {
        filters.push("(title LIKE ? OR path LIKE ?)");
        bindings.push(`%${q}%`, `%${q}%`);
      }
      if (status === "draft" || status === "published") {
        filters.push("status = ?");
        bindings.push(status);
      }
      const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
      const rows = await all<PageRow>(
        c.env.DB,
        `SELECT * FROM pages ${where} ORDER BY updated_at DESC LIMIT ?`,
        ...bindings,
        limit,
      );
      return { text: JSON.stringify({ pages: rows.map(pageView) }, null, 2) };
    }

    case "get_page": {
      const page = await getPage(c.env, input);
      return {
        text: JSON.stringify(
          {
            ...pageView(page),
            html: page.html,
            css: page.css,
            excerpt: page.excerpt,
            seoTitle: page.seo_title,
            seoDescription: page.seo_description,
            includeHeader: Boolean(page.include_header),
            includeFooter: Boolean(page.include_footer),
            allowScripts: Boolean(page.allow_scripts),
          },
          null,
          2,
        ),
      };
    }

    case "create_page": {
      const title = requireText(input.title, "title");
      const slug = slugify(text(input.slug) || title) || "untitled-page";
      let path = text(input.path) || `/${slug}`;
      if (!path.startsWith("/")) path = `/${path}`;
      path = `/${path.split("/").filter(Boolean).join("/")}` || `/${slug}`;
      assertAllowedPath(path, slug);
      const id = randomId("pag");
      const timestamp = now();
      const status = text(input.status) === "published" ? "published" : "draft";
      try {
        await run(
          c.env.DB,
          `INSERT INTO pages
            (id, slug, path, title, html, css, excerpt, seo_title, seo_description, status, template,
             include_header, include_footer, allow_scripts, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'page', ?, ?, ?, ?, ?, ?)`,
          id,
          slug,
          path,
          title,
          text(input.html),
          text(input.css),
          text(input.excerpt),
          text(input.seoTitle),
          text(input.seoDescription),
          status,
          bool(input.includeHeader, true) ? 1 : 0,
          bool(input.includeFooter, true) ? 1 : 0,
          bool(input.allowScripts, false) ? 1 : 0,
          identity.userId,
          timestamp,
          timestamp,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("UNIQUE")) throw new AppError(409, "path_conflict", "That slug or path is already in use");
        throw error;
      }
      if (status === "published") await publishPage(c.env, id, origin);
      const page = await first<PageRow>(c.env.DB, "SELECT * FROM pages WHERE id = ?", id);
      await logActivity(c.env, {
        actorId: identity.userId,
        action: "mcp.page.create",
        entityType: "page",
        entityId: id,
        detail: { title, path },
      });
      return { text: JSON.stringify({ page: page ? pageView(page) : { id } }, null, 2) };
    }

    case "update_page": {
      const page = await getPage(c.env, input);
      const slug = text(input.slug) || page.slug;
      let path = text(input.path) || page.path;
      if (!path.startsWith("/")) path = `/${path}`;
      path = `/${path.split("/").filter(Boolean).join("/")}` || "/";
      assertAllowedPath(path, slug);
      const status = text(input.status) === "draft" ? "draft" : text(input.status) === "published" ? "published" : page.status;
      try {
        await run(
          c.env.DB,
          `UPDATE pages SET title = ?, slug = ?, path = ?, html = ?, css = ?, excerpt = ?, seo_title = ?,
             seo_description = ?, status = ?, include_header = ?, include_footer = ?, allow_scripts = ?, updated_at = ?
           WHERE id = ?`,
          text(input.title) || page.title,
          slug,
          path,
          input.html === undefined ? page.html : text(input.html),
          input.css === undefined ? page.css : text(input.css),
          input.excerpt === undefined ? page.excerpt : text(input.excerpt),
          input.seoTitle === undefined ? page.seo_title : text(input.seoTitle),
          input.seoDescription === undefined ? page.seo_description : text(input.seoDescription),
          status,
          input.includeHeader === undefined ? page.include_header : bool(input.includeHeader, true) ? 1 : 0,
          input.includeFooter === undefined ? page.include_footer : bool(input.includeFooter, true) ? 1 : 0,
          input.allowScripts === undefined ? page.allow_scripts : bool(input.allowScripts, false) ? 1 : 0,
          now(),
          page.id,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("UNIQUE")) throw new AppError(409, "path_conflict", "That slug or path is already in use");
        throw error;
      }
      if (status === "published") await publishPage(c.env, page.id, origin);
      const saved = await first<PageRow>(c.env.DB, "SELECT * FROM pages WHERE id = ?", page.id);
      await logActivity(c.env, {
        actorId: identity.userId,
        action: "mcp.page.update",
        entityType: "page",
        entityId: page.id,
        detail: { title: saved?.title ?? page.title, path },
      });
      return { text: JSON.stringify({ page: saved ? pageView(saved) : pageView(page) }, null, 2) };
    }

    case "publish_page": {
      const page = await getPage(c.env, input);
      await run(c.env.DB, "UPDATE pages SET status = 'published', updated_at = ? WHERE id = ?", now(), page.id);
      const published = await publishPage(c.env, page.id, origin);
      await logActivity(c.env, {
        actorId: identity.userId,
        action: "mcp.page.publish",
        entityType: "page",
        entityId: page.id,
        detail: published,
      });
      return { text: JSON.stringify({ published }, null, 2) };
    }

    case "list_components": {
      const rows = await all<ComponentRow>(c.env.DB, "SELECT * FROM components ORDER BY updated_at DESC");
      return { text: JSON.stringify({ components: rows.map(componentView) }, null, 2) };
    }

    case "get_component": {
      const slug = requireText(input.slug, "slug");
      const component = await first<ComponentRow>(c.env.DB, "SELECT * FROM components WHERE slug = ?", slug);
      if (!component) throw new AppError(404, "not_found", "Component not found");
      return {
        text: JSON.stringify({ ...componentView(component), html: component.html, css: component.css }, null, 2),
      };
    }

    case "create_component": {
      const name = requireText(input.name, "name");
      const slug = slugify(text(input.slug) || name) || "untitled-component";
      const id = randomId("cmp");
      const timestamp = now();
      const type = text(input.type) || "section";
      try {
        await run(
          c.env.DB,
          `INSERT INTO components (id, slug, name, type, description, html, css, include_in_ai, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
          id,
          slug,
          name,
          type,
          text(input.description),
          text(input.html),
          text(input.css),
          identity.userId,
          timestamp,
          timestamp,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("UNIQUE")) throw new AppError(409, "slug_conflict", "A component with this slug already exists");
        throw error;
      }
      const component = await first<ComponentRow>(c.env.DB, "SELECT * FROM components WHERE id = ?", id);
      return { text: JSON.stringify({ component: component ? componentView(component) : { id, slug } }, null, 2) };
    }

    case "update_component": {
      const slug = requireText(input.slug, "slug");
      const component = await first<ComponentRow>(c.env.DB, "SELECT * FROM components WHERE slug = ?", slug);
      if (!component) throw new AppError(404, "not_found", "Component not found");
      await run(
        c.env.DB,
        "UPDATE components SET name = ?, html = ?, css = ?, description = ?, updated_at = ? WHERE id = ?",
        text(input.name) || component.name,
        input.html === undefined ? component.html : text(input.html),
        input.css === undefined ? component.css : text(input.css),
        input.description === undefined ? component.description : text(input.description),
        now(),
        component.id,
      );
      const saved = await first<ComponentRow>(c.env.DB, "SELECT * FROM components WHERE id = ?", component.id);
      return { text: JSON.stringify({ component: saved ? componentView(saved) : componentView(component) }, null, 2) };
    }

    case "list_media": {
      const rows = await all<{
        id: string;
        slug: string;
        filename: string;
        mime_type: string;
        width: number;
        height: number;
        alt_text: string;
        ai_description: string;
        created_at: number;
      }>(
        c.env.DB,
        "SELECT id, slug, filename, mime_type, width, height, alt_text, ai_description, created_at FROM media ORDER BY created_at DESC",
      );
      return {
        text: JSON.stringify(
          {
            media: rows.map((row) => ({
              id: row.id,
              slug: row.slug,
              filename: row.filename,
              mimeType: row.mime_type,
              width: row.width,
              height: row.height,
              altText: row.alt_text,
              aiDescription: row.ai_description,
              url: `${origin.replace(/\/$/, "")}/media/${encodeURIComponent(row.slug)}.webp`,
              createdAt: new Date(row.created_at).toISOString(),
            })),
          },
          null,
          2,
        ),
      };
    }

    case "list_plugins": {
      const rows = await all<{
        id: string;
        slug: string;
        name: string;
        version: string;
        author: string;
        description: string;
        manifest_json: string;
        status: string;
        license_status: string;
        installed_at: number;
      }>(c.env.DB, "SELECT * FROM plugins ORDER BY installed_at");
      return {
        text: JSON.stringify(
          {
            plugins: rows.map((row) => {
              let manifest: unknown = null;
              try {
                manifest = JSON.parse(row.manifest_json);
              } catch {
                manifest = null;
              }
              return {
                id: row.id,
                slug: row.slug,
                name: row.name,
                version: row.version,
                author: row.author,
                description: row.description,
                status: row.status,
                licenseStatus: row.license_status,
                installedAt: new Date(row.installed_at).toISOString(),
                manifest,
              };
            }),
          },
          null,
          2,
        ),
      };
    }

    case "list_blog_posts": {
      const status = text(input.status);
      const limit = Math.min(100, Math.max(1, num(input.limit, 30)));
      const rows = await all<BlogPostRow>(
        c.env.DB,
        status === "draft" || status === "published"
          ? "SELECT * FROM blog_posts WHERE status = ? ORDER BY updated_at DESC LIMIT ?"
          : "SELECT * FROM blog_posts ORDER BY updated_at DESC LIMIT ?",
        ...(status === "draft" || status === "published" ? [status] : []),
        limit,
      );
      return {
        text: JSON.stringify(
          {
            posts: rows.map((row) => ({
              id: row.id,
              slug: row.slug,
              path: row.path,
              title: row.title,
              status: row.status,
              publishedVersion: row.published_version,
              updatedAt: new Date(row.updated_at).toISOString(),
            })),
          },
          null,
          2,
        ),
      };
    }

    case "create_blog_post": {
      const title = requireText(input.title, "title");
      const slug = slugify(text(input.slug) || title) || "untitled-article";
      let path = text(input.path) || `/blog/${slug}`;
      if (!path.startsWith("/")) path = `/${path}`;
      path = `/${path.split("/").filter(Boolean).join("/")}` || `/blog/${slug}`;
      assertAllowedPath(path, slug);
      const id = randomId("blg");
      const timestamp = now();
      try {
        await run(
          c.env.DB,
          `INSERT INTO blog_posts
            (id, slug, path, title, excerpt, html, css, status, seo_title, seo_description,
             allow_scripts, include_header, include_footer, author_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', '', '', 0, 1, 1, ?, ?, ?)`,
          id,
          slug,
          path,
          title,
          text(input.excerpt),
          text(input.html),
          text(input.css),
          identity.userId,
          timestamp,
          timestamp,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("UNIQUE")) throw new AppError(409, "path_conflict", "That slug or path is already in use");
        throw error;
      }
      const post = await first<BlogPostRow>(c.env.DB, "SELECT * FROM blog_posts WHERE id = ?", id);
      return {
        text: JSON.stringify(
          {
            post: post
              ? { id: post.id, slug: post.slug, path: post.path, title: post.title, status: post.status }
              : { id, slug, path, title },
          },
          null,
          2,
        ),
      };
    }

    case "generate_content": {
      const kind = text(input.kind);
      if (!["page", "component", "content", "plugin", "alt-text"].includes(kind)) {
        throw new AppError(400, "invalid_arguments", "kind must be one of page, component, content, plugin, alt-text");
      }
      const prompt = requireText(input.prompt, "prompt");
      const result = await generateArtifact(c.env, {
        kind: kind as "page" | "component" | "content" | "plugin" | "alt-text",
        prompt,
        context: args(input.context),
        createdBy: identity.userId,
      });
      return {
        text: JSON.stringify(
          { kind: result.artifact.kind, result: result.artifact.value, provider: result.provider, model: result.model },
          null,
          2,
        ),
      };
    }

    case "publish_blog_post": {
      const id = requireText(input.id, "id");
      const post = await first<BlogPostRow>(c.env.DB, "SELECT * FROM blog_posts WHERE id = ?", id);
      if (!post) throw new AppError(404, "not_found", "Blog post not found");
      const result = await publishBlogPost(c.env, id, origin);
      return { text: JSON.stringify({ published: result }, null, 2) };
    }

    default:
      throw new AppError(404, "unknown_tool", `Unknown tool: ${name}`);
  }
}

function cors(headers: Headers): Headers {
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "authorization, content-type, mcp-session-id, mcp-protocol-version");
  headers.set("Access-Control-Expose-Headers", "mcp-session-id");
  return headers;
}

function jsonRpcResponse(
  _c: Context<AppEnv>,
  id: string | number | null,
  result: unknown,
  status = 200,
): Response {
  const headers = cors(new Headers({ "content-type": "application/json; charset=utf-8" }));
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { status, headers });
}

function jsonRpcError(
  _c: Context<AppEnv>,
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): Response {
  const headers = cors(new Headers({ "content-type": "application/json; charset=utf-8" }));
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } }),
    { status: code === -32600 || code === -32700 ? 400 : 200, headers },
  );
}

export function registerMcpRoutes(app: Hono<AppEnv>): void {
  app.options("/api/mcp", () => {
    return new Response(null, { status: 204, headers: cors(new Headers()) });
  });

  app.get("/api/mcp", async () => {
    const headers = cors(new Headers({ "content-type": "application/json; charset=utf-8" }));
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Use POST for MCP JSON-RPC requests" },
        result: {
          endpoint: "/api/mcp",
          transport: "streamable-http",
          authentication: "Bearer API key",
          protocolVersion: "2025-06-18",
        },
      }),
      { status: 405, headers },
    );
  });

  app.post("/api/mcp", async (c) => {
    let identity: McpIdentity;
    try {
      identity = await authenticate(c);
    } catch (error) {
      const headers = cors(new Headers({ "content-type": "application/json; charset=utf-8" }));
      headers.set("WWW-Authenticate", 'Bearer realm="cfpress-mcp"');
      const status = error instanceof AppError ? error.status : 401;
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32001, message: error instanceof Error ? error.message : "Unauthorized" },
        }),
        { status, headers },
      );
    }

    const raw = await c.req.text();
    if (raw.length > MAX_MCP_BODY_BYTES) {
      return jsonRpcError(c, null, -32600, "Request body is too large");
    }

    let payload: JsonRpcRequest;
    try {
      payload = JSON.parse(raw) as JsonRpcRequest;
    } catch {
      return jsonRpcError(c, null, -32700, "Parse error");
    }

    const id = payload.id ?? null;
    const method = payload.method ?? "";
    const params = args(payload.params);

    if (payload.jsonrpc !== "2.0" || !method) {
      return jsonRpcError(c, id, -32600, "Invalid JSON-RPC request");
    }

    if (method === "initialize") {
      return jsonRpcResponse(c, id, {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: {
          name: "cfpress",
          version: c.env.CFPRESS_VERSION ?? "0.1.0",
          title: "CFPress",
        },
        instructions:
          "CFPress is a theme-free CMS. Call get_site_context first, then use components and media slugs that already exist. Generated drafts require an explicit publish_page call.",
      });
    }

    if (method === "notifications/initialized" || method === "notifications/cancelled") {
      return new Response(null, { status: 202, headers: cors(new Headers()) });
    }

    if (method === "ping") {
      return jsonRpcResponse(c, id, {});
    }

    if (method === "tools/list") {
      return jsonRpcResponse(c, id, {
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      });
    }

    if (method === "tools/call") {
      const name = text(params.name);
      const tool = tools.find((candidate) => candidate.name === name);
      if (!tool) return jsonRpcError(c, id, -32601, `Unknown tool: ${name}`);
      try {
        requireScope(identity, tool.scope);
        const outcome = await callTool(c, identity, name, args(params.arguments));
        return jsonRpcResponse(c, id, {
          content: [{ type: "text", text: outcome.text }],
          ...(outcome.isError ? { isError: true } : {}),
        });
      } catch (error) {
        if (error instanceof AppError) {
          return jsonRpcResponse(c, id, {
            content: [{ type: "text", text: JSON.stringify({ error: error.code, message: error.message, details: error.details }) }],
            isError: true,
          });
        }
        return jsonRpcResponse(c, id, {
          content: [{ type: "text", text: JSON.stringify({ error: "tool_failed", message: error instanceof Error ? error.message : String(error) }) }],
          isError: true,
        });
      }
    }

    return jsonRpcError(c, id, -32601, `Method not found: ${method}`);
  });
}
