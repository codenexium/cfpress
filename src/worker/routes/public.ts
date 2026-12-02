import type { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../env";
import { decodePublicPreview } from "../services/preview";
import { resolvePublicPath } from "../services/publish";
import { canonicalHost } from "../services/settings";
import { fail } from "../lib/response";

const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0F172A"/><path d="M17 21h30v23H17z" fill="none" stroke="#4F46E5" stroke-width="4"/><path d="M24 28h16M24 36h10" stroke="#fff" stroke-width="3" stroke-linecap="round"/></svg>`;

async function serveAdminAsset(c: Context<AppEnv>): Promise<Response> {
  const url = new URL(c.req.url);
  const path = url.pathname === "/admin" ? "/admin/" : url.pathname;
  if (path === "/admin/") {
    url.pathname = "/admin/index.html";
  } else {
    url.pathname = path;
  }

  let response = await c.env.ASSETS.fetch(new Request(url.toString(), { method: "GET" }));
  const isClientRoute = !/\.[a-z0-9]+$/i.test(path);
  if (response.status === 404 && isClientRoute) {
    url.pathname = "/admin/index.html";
    response = await c.env.ASSETS.fetch(new Request(url.toString(), { method: "GET" }));
  }
  if (response.status === 404) {
    return fail(c, 404, "asset_not_found", "Admin asset not found");
  }

  const headers = new Headers(response.headers);
  if (path.startsWith("/admin/assets/")) {
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
  } else {
    headers.set("Cache-Control", "no-cache");
  }
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(response.body, { status: response.status, headers });
}

export function registerPublicRoutes(app: Hono<AppEnv>): void {
  app.get("/favicon.ico", (c) =>
    c.body(FAVICON, 200, { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" }),
  );
  app.get("/favicon.svg", (c) =>
    c.body(FAVICON, 200, { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" }),
  );

  app.get("/admin", (c) => c.redirect("/admin/", 302));
  app.get("/admin/", serveAdminAsset);
  app.get("/admin/*", serveAdminAsset);

  app.get("/api/preview/:token", async (c) => {
    const token = c.req.param("token");
    const preview = await decodePublicPreview(c.env, token);
    if (!preview) return fail(c, 404, "preview_not_found", "This preview link is invalid or has expired");
    return c.html(preview.html, 200, {
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    });
  });

  app.get("*", async (c) => {
    const url = new URL(c.req.url);
    const lockedHost = await canonicalHost(c.env);
    if (lockedHost && url.host !== lockedHost) {
      return c.redirect(`https://${lockedHost}${url.pathname}${url.search}`, 301);
    }

    const result = await resolvePublicPath(c.env, url.pathname, url.origin);
    if (result.redirect) return c.redirect(result.redirect, result.status as 301 | 302 | 307 | 308);
    const etag = result.headers.ETag;
    if (etag && c.req.header("if-none-match") === etag) {
      return c.body(null, 304, { ETag: etag, "Cache-Control": result.headers["Cache-Control"] ?? "no-cache" });
    }
    if (c.req.method === "HEAD") {
      return new Response(null, { status: result.status, headers: result.headers });
    }
    return new Response(result.html, { status: result.status, headers: result.headers });
  });
}
