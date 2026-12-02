import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "../env";
import type { ApiFailure, ApiSuccess } from "../../shared/types";

export class AppError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: ContentfulStatusCode, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function ok<T>(c: Context<AppEnv>, data: T, status: ContentfulStatusCode = 200): Response {
  const body: ApiSuccess<T> = {
    ok: true,
    data,
    requestId: c.get("requestId") || "unknown",
  };
  return c.json(body, status);
}

export function fail(
  c: Context<AppEnv>,
  status: ContentfulStatusCode,
  code: string,
  message: string,
  details?: unknown,
): Response {
  const body: ApiFailure = {
    ok: false,
    error: { code, message, ...(details === undefined ? {} : { details }) },
    requestId: c.get("requestId") || "unknown",
  };
  return c.json(body, status);
}

export function notFound(c: Context<AppEnv>, message = "Not found"): Response {
  return fail(c, 404, "not_found", message);
}

export function unauthorized(c: Context<AppEnv>, message = "Authentication required"): Response {
  return fail(c, 401, "unauthorized", message);
}

export function forbidden(c: Context<AppEnv>, message = "Permission denied"): Response {
  return fail(c, 403, "forbidden", message);
}

export function badRequest(c: Context<AppEnv>, message: string, details?: unknown): Response {
  return fail(c, 400, "bad_request", message, details);
}

export function serverError(c: Context<AppEnv>, message = "Internal server error"): Response {
  return fail(c, 500, "internal_error", message);
}
