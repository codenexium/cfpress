import type { Hono } from "hono";
import type { AppEnv } from "../env";
import type { ComponentRow, PageRow } from "../../shared/types";
import { aiCompleteSchema, aiGenerateSchema } from "../../shared/schemas";
import { AI_PROVIDERS, RESERVED_PATHS, RESERVED_SLUGS } from "../../shared/constants";
import { z } from "zod";
import { all, first, logActivity, now, run } from "../db/client";
import { AppError, ok } from "../lib/response";
import { randomId, sha256Hex } from "../lib/crypto";
import { requestIp } from "../services/auth";
import { assertScope } from "../services/auth";
import { rateLimit } from "../lib/rate-limit";
import { completePrompt, generateArtifact, type GenerateResult } from "../services/ai";
import { listAiModels } from "../services/model-catalog";
import { installPlugin } from "../services/plugins";

function assertAllowedPath(path: string, slug: string): void {
  if (RESERVED_PATHS.has(path)) throw new AppError(409, "reserved_path", `${path} is reserved by CFPress`);
  if (RESERVED_SLUGS.has(slug)) throw new AppError(409, "reserved_slug", `${slug} is reserved by CFPress`);
}

async function createPageDraft(
  env: AppEnv["Bindings"],
  value: Extract<GenerateResult["artifact"], { kind: "page" }>["value"],
  actorId: string | null,
): Promise<PageRow> {
  assertAllowedPath(value.path, value.slug);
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
      value.slug,
      value.path,
      value.title,
      value.html,
      value.css,
      value.excerpt,
      value.seoTitle,
      value.seoDescription,
      actorId,
      timestamp,
      timestamp,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("UNIQUE")) {
      throw new AppError(409, "path_conflict", "The AI chose a slug or path that is already in use. Edit it and save again.");
    }
    throw error;
  }
  const page = await first<PageRow>(env.DB, "SELECT * FROM pages WHERE id = ?", id);
  if (!page) throw new AppError(500, "create_failed", "The AI draft could not be saved");
  return page;
}

async function createComponentDraft(
  env: AppEnv["Bindings"],
  value: Extract<GenerateResult["artifact"], { kind: "component" }>["value"],
  actorId: string | null,
): Promise<ComponentRow> {
  const id = randomId("cmp");
  const timestamp = now();
  try {
    await run(
      env.DB,
      `INSERT INTO components (id, slug, name, type, description, html, css, include_in_ai, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      id,
      value.slug,
      value.name,
      value.type,
      value.description,
      value.html,
      value.css,
      actorId,
      timestamp,
      timestamp,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("UNIQUE")) {
      throw new AppError(409, "slug_conflict", "A component with this slug already exists. Ask the AI for another name.");
    }
    throw error;
  }
  const component = await first<ComponentRow>(env.DB, "SELECT * FROM components WHERE id = ?", id);
  if (!component) throw new AppError(500, "create_failed", "The AI component could not be saved");
  return component;
}

async function createBlogDraft(
  env: AppEnv["Bindings"],
  value: Extract<GenerateResult["artifact"], { kind: "content" }>["value"],
  actorId: string | null,
): Promise<Record<string, unknown>> {
  assertAllowedPath(value.path, value.slug);
  const id = randomId("blg");
  const timestamp = now();
  try {
    await run(
      env.DB,
      `INSERT INTO blog_posts
        (id, slug, path, title, excerpt, html, css, status, seo_title, seo_description,
         allow_scripts, include_header, include_footer, author_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, 0, 1, 1, ?, ?, ?)`,
      id,
      value.slug,
      value.path,
      value.title,
      value.excerpt,
      value.html,
      value.css,
      value.seoTitle,
      value.seoDescription,
      actorId,
      timestamp,
      timestamp,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("UNIQUE")) {
      throw new AppError(409, "path_conflict", "The AI chose a blog path that is already in use. Edit it and save again.");
    }
    throw error;
  }
  return { id, slug: value.slug, path: value.path, title: value.title, status: "draft" };
}

export function registerAiRoutes(app: Hono<AppEnv>): void {
  app.get("/api/admin/ai/models", async (c) => {
    assertScope(c, "ai:generate");
    const provider = z.enum(AI_PROVIDERS).parse(c.req.query("provider") ?? "workers-ai");
    return ok(c, await listAiModels(c.env, provider, c.req.query("refresh") === "1"));
  });

  app.post("/api/admin/ai/complete", async (c) => {
    assertScope(c, "ai:generate");
    const user = c.get("user");
    const limit = await rateLimit(c.env, `ai:complete:${user?.id ?? requestIp(c)}`, 30, 10 * 60);
    if (!limit.allowed) throw new AppError(429, "rate_limited", `Try again in ${limit.retryAfter} seconds`);
    const input = aiCompleteSchema.parse(await c.req.json());
    const result = await completePrompt(c.env, {
      prompt: input.prompt,
      ...(input.system ? { system: input.system } : {}),
      mode: input.mode,
      context: input.context as Record<string, unknown>,
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      kind: input.kind ?? (input.mode === "json" ? "completion-json" : "completion-text"),
      createdBy: user?.id ?? null,
    });
    await logActivity(c.env, {
      actorId: user?.id ?? null,
      actorEmail: user?.email ?? "system",
      action: "ai.complete",
      entityType: "ai_generation",
      entityId: result.generationId,
      detail: { provider: result.provider, model: result.model, mode: input.mode, kind: input.kind ?? "" },
      ip: requestIp(c),
    });
    return ok(c, {
      generationId: result.generationId,
      provider: result.provider,
      model: result.model,
      text: result.text,
      json: result.json,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
    });
  });

  app.post("/api/admin/ai/generate", async (c) => {
    assertScope(c, "ai:generate");
    const input = aiGenerateSchema.parse(await c.req.json());
    const context = input.context as Record<string, unknown>;
    const result = await generateArtifact(c.env, {
      kind: input.kind,
      prompt: input.prompt,
      context,
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.model ? { model: input.model } : {}),
      createdBy: c.get("user")?.id ?? null,
    });

    let created: Record<string, unknown> | null = null;
    const create = context.create === true;
    if (create) {
      switch (result.artifact.kind) {
        case "page": {
          const page = await createPageDraft(c.env, result.artifact.value, c.get("user")?.id ?? null);
          created = { type: "page", id: page.id, path: page.path, slug: page.slug, title: page.title };
          break;
        }
        case "component": {
          const component = await createComponentDraft(c.env, result.artifact.value, c.get("user")?.id ?? null);
          created = { type: "component", id: component.id, slug: component.slug, name: component.name };
          break;
        }
        case "content": {
          created = { type: "blog", ...(await createBlogDraft(c.env, result.artifact.value, c.get("user")?.id ?? null)) };
          break;
        }
        case "plugin": {
          if (context.install === true) {
            const installed = await installPlugin(c.env, result.artifact.value, {
              licenseKey: typeof context.licenseKey === "string" ? context.licenseKey : "",
              source: "ai",
            });
            created = { type: "plugin", ...installed };
          }
          break;
        }
        case "alt-text": {
          const mediaId = typeof context.mediaId === "string" ? context.mediaId : "";
          if (mediaId) {
            await run(
              c.env.DB,
              "UPDATE media SET alt_text = ?, ai_description = ?, updated_at = ? WHERE id = ?",
              result.artifact.value.altText,
              result.artifact.value.aiDescription,
              now(),
              mediaId,
            );
            created = { type: "media", id: mediaId };
          }
          break;
        }
      }
    }

    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "ai.generate",
      entityType: result.artifact.kind,
      entityId: result.generationId,
      detail: { provider: result.provider, model: result.model, created },
      ip: requestIp(c),
    });

    return ok(c, {
      generationId: result.generationId,
      kind: result.artifact.kind,
      provider: result.provider,
      model: result.model,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      result: result.artifact.value,
      created,
    });
  });

  app.get("/api/admin/ai/generations", async (c) => {
    assertScope(c, "ai:generate");
    const rows = await all<{
      id: string;
      provider: string;
      model: string;
      kind: string;
      prompt: string;
      status: string;
      error: string;
      tokens_in: number;
      tokens_out: number;
      created_at: number;
    }>(
      c.env.DB,
      `SELECT id, provider, model, kind, prompt, status, error, tokens_in, tokens_out, created_at
       FROM ai_generations ORDER BY created_at DESC LIMIT 50`,
    );
    return ok(c, {
      items: rows.map((row) => ({
        id: row.id,
        provider: row.provider,
        model: row.model,
        kind: row.kind,
        prompt: row.prompt,
        status: row.status,
        error: row.error,
        tokensIn: row.tokens_in,
        tokensOut: row.tokens_out,
        createdAt: new Date(row.created_at).toISOString(),
      })),
    });
  });

  app.post("/api/admin/ai/fingerprint", async (c) => {
    assertScope(c, "ai:generate");
    const context = await all<{ slug: string }>(c.env.DB, "SELECT slug FROM components ORDER BY slug");
    const [name] = await all<{ value: string }>(c.env.DB, "SELECT value FROM settings WHERE key = 'business_profile'");
    return ok(c, {
      fingerprint: await sha256Hex(JSON.stringify({ components: context, business: name?.value ?? "" })),
    });
  });
}
