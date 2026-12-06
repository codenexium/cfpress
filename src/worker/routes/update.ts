import type { Hono } from "hono";
import type { AppEnv } from "../env";
import { z } from "zod";
import { updateApplySchema } from "../../shared/schemas";
import { AppError, ok } from "../lib/response";
import { logActivity } from "../db/client";
import { assertScope, requestIp, requireStepUp } from "../services/auth";
import { getUpdateConfig } from "../services/settings";
import {
  applyUpdate,
  checkForUpdate,
  currentVersion,
  manifestUrl,
  rollbackUpdate,
  updateHistory,
} from "../services/update";

const rollbackSchema = z.object({ updateId: z.string().min(1).max(120) });
const manifestOverrideSchema = z.object({ url: z.string().url().max(2048) });

export function registerUpdateRoutes(app: Hono<AppEnv>): void {
  app.get("/api/admin/update", async (c) => {
    assertScope(c, "update:read");
    const [config, version, url, history] = await Promise.all([
      getUpdateConfig(c.env),
      currentVersion(c.env),
      manifestUrl(c.env),
      updateHistory(c.env),
    ]);
    return ok(c, {
      currentVersion: version,
      manifestUrl: url,
      autoMinor: config.autoMinor,
      cloudflareConfigured: Boolean(config.cloudflareAccountId && config.cloudflareApiToken),
      workerName: config.workerName,
      history,
    });
  });

  app.get("/api/admin/update/history", async (c) => {
    assertScope(c, "update:read");
    return ok(c, { items: await updateHistory(c.env) });
  });

  app.get("/api/admin/update/check", async (c) => {
    assertScope(c, "update:read");
    const check = await checkForUpdate(c.env);
    return ok(c, {
      currentVersion: check.currentVersion,
      updateAvailable: check.updateAvailable,
      updateType: check.updateType,
      manifest: check.manifest,
      manifestUrl: await manifestUrl(c.env),
    });
  });

  app.post("/api/admin/update/check-url", async (c) => {
    assertScope(c, "update:read");
    const body = manifestOverrideSchema.parse(await c.req.json());
    const check = await checkForUpdate(c.env, body.url);
    return ok(c, {
      currentVersion: check.currentVersion,
      updateAvailable: check.updateAvailable,
      updateType: check.updateType,
      manifest: check.manifest,
      url: body.url,
    });
  });

  app.post("/api/admin/update/apply", async (c) => {
    assertScope(c, "update:write");
    requireStepUp(c);
    const body = updateApplySchema.parse(await c.req.json());
    if (body.confirm !== true) throw new AppError(400, "confirmation_required", "Confirm the update before applying it");

    const result = await applyUpdate(c.env, body.manifest, new URL(c.req.url).origin);
    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "update.apply",
      entityType: "update",
      entityId: result.toVersion,
      detail: result,
      ip: requestIp(c),
    });
    return ok(c, result);
  });

  app.post("/api/admin/update/rollback", async (c) => {
    assertScope(c, "update:write");
    requireStepUp(c);
    const body = rollbackSchema.parse(await c.req.json());
    const result = await rollbackUpdate(c.env, body.updateId, new URL(c.req.url).origin);
    await logActivity(c.env, {
      actorId: c.get("user")?.id ?? null,
      actorEmail: c.get("user")?.email ?? "system",
      action: "update.rollback",
      entityType: "update",
      entityId: body.updateId,
      detail: result,
      ip: requestIp(c),
    });
    return ok(c, result);
  });
}
