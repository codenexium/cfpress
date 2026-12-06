import type { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { aiBuildCreateSchema } from "../../shared/schemas";
import { logActivity } from "../db/client";
import { AppError, ok } from "../lib/response";
import { assertScope, requestIp } from "../services/auth";
import { getAiConfig } from "../services/settings";
import {
  createBuildPlan,
  loadPlanningContext,
  planCounts,
  type BuildPlan,
} from "../services/ai-builder";
import {
  cancelBuild,
  createBuildSession,
  getBuildSession,
  listBuildMessages,
  listBuildSessions,
  listBuildSteps,
  parseOptions,
  parsePlan,
  parseStepOutput,
  preparePlanForExecution,
  publishBuild,
  rollbackBuild,
  runBuildStep,
  skipBuildStep,
  type BuildMessageRow,
  type BuildSessionRow,
  type BuildStepRow,
} from "../services/builder-executor";
import { createPagePreview, createPostPreview } from "../services/preview";

function iso(value: number | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

function sessionView(row: BuildSessionRow, steps?: BuildStepRow[]): Record<string, unknown> {
  const plan = parsePlan(row) as BuildPlan;
  const counts = planCounts(plan);
  const total = steps?.length ?? 0;
  const complete = steps?.filter((step) => step.status === "complete").length ?? 0;
  const skipped = steps?.filter((step) => step.status === "skipped").length ?? 0;
  const failed = steps?.filter((step) => step.status === "failed").length ?? 0;
  return {
    id: row.id,
    title: row.title,
    instruction: row.instruction,
    status: row.status,
    provider: row.provider,
    model: row.model,
    summary: row.summary,
    options: parseOptions(row),
    plan: {
      summary: plan.summary,
      site: plan.site,
      pages: plan.pages.map((page) => ({ slug: page.slug, path: page.path, title: page.title, isHome: page.isHome })),
      components: plan.components.map((component) => ({
        slug: component.slug,
        name: component.name,
        type: component.type,
      })),
      galleries: plan.galleries.map((gallery) => ({ slug: gallery.slug, name: gallery.name })),
      posts: plan.posts.map((post) => ({ slug: post.slug, title: post.title, path: post.path })),
      plugins: plan.plugins.map((plugin) => ({ slug: plugin.slug, name: plugin.name })),
      notes: plan.notes ?? [],
      counts,
    },
    progress: { total, complete, skipped, failed },
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function stepView(row: BuildStepRow): Record<string, unknown> {
  return {
    id: row.id,
    sequence: row.sequence,
    kind: row.kind,
    label: row.label,
    status: row.status,
    input: safeJson(row.input_json),
    output: safeJson(row.output_json),
    artifactType: row.artifact_type,
    artifactId: row.artifact_id,
    error: row.error,
    tokensIn: row.tokens_in,
    tokensOut: row.tokens_out,
    startedAt: iso(row.started_at),
    finishedAt: iso(row.finished_at),
  };
}

function messageView(row: BuildMessageRow): Record<string, unknown> {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    createdAt: iso(row.created_at),
  };
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value || "{}");
  } catch {
    return {};
  }
}

async function sessionDetail(env: AppEnv["Bindings"], sessionId: string) {
  const session = await getBuildSession(env, sessionId);
  if (!session) throw new AppError(404, "build_not_found", "Build session not found");
  const [steps, messages] = await Promise.all([listBuildSteps(env, sessionId), listBuildMessages(env, sessionId)]);
  return {
    session: sessionView(session, steps),
    steps: steps.map(stepView),
    messages: messages.map(messageView),
  };
}

export function registerAiBuilderRoutes(app: Hono<AppEnv>): void {
  app.get("/api/admin/ai/builds", async (c) => {
    assertScope(c, "ai:generate");
    const sessions = await listBuildSessions(c.env, 40);
    return ok(c, { items: sessions.map((session) => sessionView(session)) });
  });

  app.post("/api/admin/ai/builds", async (c) => {
    assertScope(c, "ai:generate");
    const input = aiBuildCreateSchema.parse(await c.req.json());
    const config = await getAiConfig(c.env);
    const context = await loadPlanningContext(c.env);
    const generation = await createBuildPlan(c.env, config, input.instruction, input.options, context);
    const plan = await preparePlanForExecution(c.env, generation.value);
    const session = await createBuildSession(c.env, {
      instruction: input.instruction,
      options: input.options,
      plan,
      provider: generation.provider,
      model: generation.model,
      actorId: c.get("user")?.id ?? null,
    });
    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "ai.build.create",
      entityType: "ai_build",
      entityId: session.id,
      detail: { pages: plan.pages.length, components: plan.components.length },
      ip: requestIp(c),
    });
    return ok(c, await sessionDetail(c.env, session.id));
  });

  app.get("/api/admin/ai/builds/:id", async (c) => {
    assertScope(c, "ai:generate");
    return ok(c, await sessionDetail(c.env, c.req.param("id")));
  });

  app.post("/api/admin/ai/builds/:id/run", async (c) => {
    assertScope(c, "ai:generate");
    const body = z
      .object({ stepId: z.string().max(80).optional() })
      .parse(await c.req.json().catch(() => ({})));
    const sessionId = c.req.param("id");
    const outcome = await runBuildStep(c.env, sessionId, body.stepId ?? null, new URL(c.req.url).origin);
    const detail = await sessionDetail(c.env, sessionId);
    return ok(c, {
      ...detail,
      step: stepView(outcome.step),
      nextStepId: outcome.nextStepId,
      done: outcome.done,
      ...(outcome.error ? { error: outcome.error } : {}),
    });
  });

  app.post("/api/admin/ai/builds/:id/skip", async (c) => {
    assertScope(c, "ai:generate");
    const body = z.object({ stepId: z.string().min(1).max(80) }).parse(await c.req.json());
    const sessionId = c.req.param("id");
    const outcome = await skipBuildStep(c.env, sessionId, body.stepId);
    const detail = await sessionDetail(c.env, sessionId);
    return ok(c, {
      ...detail,
      step: stepView(outcome.step),
      nextStepId: outcome.nextStepId,
      done: outcome.done,
    });
  });

  app.post("/api/admin/ai/builds/:id/cancel", async (c) => {
    assertScope(c, "ai:generate");
    const sessionId = c.req.param("id");
    await cancelBuild(c.env, sessionId);
    return ok(c, await sessionDetail(c.env, sessionId));
  });

  app.post("/api/admin/ai/builds/:id/publish", async (c) => {
    assertScope(c, "content:write");
    const sessionId = c.req.param("id");
    const result = await publishBuild(c.env, sessionId, new URL(c.req.url).origin);
    return ok(c, { ...result, ...(await sessionDetail(c.env, sessionId)) });
  });

  app.post("/api/admin/ai/builds/:id/rollback", async (c) => {
    assertScope(c, "content:write");
    const sessionId = c.req.param("id");
    const result = await rollbackBuild(c.env, sessionId, new URL(c.req.url).origin);
    return ok(c, { ...result, ...(await sessionDetail(c.env, sessionId)) });
  });

  app.post("/api/admin/ai/builds/:id/preview", async (c) => {
    assertScope(c, "ai:generate");
    const body = z
      .object({ pageId: z.string().max(80).optional(), postId: z.string().max(80).optional() })
      .parse(await c.req.json().catch(() => ({})));
    const sessionId = c.req.param("id");
    const origin = new URL(c.req.url).origin;

    if (body.postId) {
      const url = await createPostPreview(c.env, body.postId, origin, { sameOrigin: true });
      return ok(c, { url, postId: body.postId });
    }
    if (body.pageId) {
      const url = await createPagePreview(c.env, body.pageId, origin, { sameOrigin: true });
      return ok(c, { url, pageId: body.pageId });
    }

    const session = await getBuildSession(c.env, sessionId);
    if (!session) throw new AppError(404, "build_not_found", "Build session not found");
    const plan = parsePlan(session);
    const steps = await listBuildSteps(c.env, sessionId);
    const pageOutputs = steps
      .filter((step) => step.status === "complete" && step.artifact_type === "page")
      .map((step) => parseStepOutput(step))
      .filter((output) => output.artifactId);
    if (!pageOutputs.length) throw new AppError(409, "no_pages", "This build has no completed pages to preview yet");
    const home = plan.pages.find((page) => page.isHome);
    const target =
      pageOutputs.find((output) => output.slug === home?.slug) ??
      pageOutputs.find((output) => output.path === "/") ??
      pageOutputs[0]!;
    const url = await createPagePreview(c.env, target.artifactId!, origin, { sameOrigin: true });
    return ok(c, { url, pageId: target.artifactId, path: target.path, title: target.title });
  });
}
