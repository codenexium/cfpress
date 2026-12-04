import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import type { AppEnv } from "./env";
import { AppError, fail } from "./lib/response";
import {
  adminGuard,
  database,
  requestContext,
  securityHeaders,
  sessionLoader,
} from "./middleware";
import { registerSystemRoutes } from "./routes/system";
import { registerSetupRoutes } from "./routes/setup";
import { registerAuthRoutes } from "./routes/auth";
import { registerAdminRoutes } from "./routes/admin";
import { registerPublicRoutes } from "./routes/public";
import { registerMediaRoutes } from "./routes/media";
import { registerMcpRoutes } from "./routes/mcp";
import { registerPluginRoutes } from "./routes/plugins";
import { registerBackupRoutes } from "./routes/backup";
import { registerUpdateRoutes } from "./routes/update";
import { registerAiRoutes } from "./routes/ai";
import { registerAiBuilderRoutes } from "./routes/ai-builder";
import { registerTagRoutes } from "./routes/tags";

export function createApp() {
  const app = new Hono<AppEnv>();

  app.use("*", requestContext);
  app.use("*", securityHeaders);
  app.use("*", database);
  app.use("*", sessionLoader);

  app.onError((error, c) => {
    if (error instanceof AppError) {
      return fail(c, error.status, error.code, error.message, error.details);
    }
    if (error instanceof ZodError) {
      return fail(c, 400, "validation_error", "Invalid request", error.issues);
    }
    if (error instanceof HTTPException) {
      return fail(c, error.status, "http_error", error.message);
    }
    console.error("Unhandled request error", {
      requestId: c.get("requestId"),
      path: new URL(c.req.url).pathname,
      error: error instanceof Error ? error.message : String(error),
    });
    return fail(c, 500, "internal_error", "Internal server error");
  });

  registerSystemRoutes(app);
  registerSetupRoutes(app);
  registerAuthRoutes(app);
  registerMcpRoutes(app);

  app.use("/api/admin/*", adminGuard);
  app.use("/api/admin", adminGuard);
  registerAdminRoutes(app);
  registerPluginRoutes(app);
  registerBackupRoutes(app);
  registerUpdateRoutes(app);
  registerAiRoutes(app);
  registerAiBuilderRoutes(app);
  registerTagRoutes(app);
  registerMediaRoutes(app);

  registerPublicRoutes(app);

  app.notFound((c) => fail(c, 404, "not_found", "Route not found"));
  return app;
}
