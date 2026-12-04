import type { Env } from "../env";
import { PREVIEW_PREFIX } from "../../shared/constants";
import { randomToken } from "../lib/crypto";
import type { BlogPostRow, PageRow } from "../../shared/types";
import { first } from "../db/client";
import { renderBlogPost, renderPageDocument } from "./render";
import { previewOrigin } from "./publish";

interface StoredPreview {
  html: string;
  kind: "page" | "post";
  id: string;
  expiresAt: number;
}

export async function createPagePreview(
  env: Env,
  pageId: string,
  requestOrigin: string,
  options: { sameOrigin?: boolean } = {},
): Promise<string> {
  const page = await first<PageRow>(env.DB, "SELECT * FROM pages WHERE id = ?", pageId);
  if (!page) throw new Error("Page not found");
  const origin = options.sameOrigin ? requestOrigin : await previewOrigin(env, requestOrigin);
  const rendered = await renderPageDocument(env, page, { origin, preview: true });
  const token = randomToken(24);
  const expiresAt = Date.now() + 10 * 60 * 1000;
  const payload: StoredPreview = { html: rendered.html, kind: "page", id: pageId, expiresAt };
  await env.KV.put(`${PREVIEW_PREFIX}${token}`, JSON.stringify(payload), { expirationTtl: 600 });
  return `${origin}/api/preview/${token}`;
}

export async function createPostPreview(
  env: Env,
  postId: string,
  requestOrigin: string,
  options: { sameOrigin?: boolean } = {},
): Promise<string> {
  const post = await first<BlogPostRow>(env.DB, "SELECT * FROM blog_posts WHERE id = ?", postId);
  if (!post) throw new Error("Blog post not found");
  const origin = options.sameOrigin ? requestOrigin : await previewOrigin(env, requestOrigin);
  const html = await renderBlogPost(env, post, { origin, preview: true });
  const token = randomToken(24);
  const expiresAt = Date.now() + 10 * 60 * 1000;
  const payload: StoredPreview = { html, kind: "post", id: postId, expiresAt };
  await env.KV.put(`${PREVIEW_PREFIX}${token}`, JSON.stringify(payload), { expirationTtl: 600 });
  return `${origin}/api/preview/${token}`;
}

export async function decodePublicPreview(env: Env, token: string): Promise<{ html: string; expiresAt: number } | null> {
  const raw = await env.KV.get<StoredPreview>(`${PREVIEW_PREFIX}${token}`, "json");
  if (!raw || raw.expiresAt < Date.now()) return null;
  return { html: raw.html, expiresAt: raw.expiresAt };
}
