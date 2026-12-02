import type { ApiFailurePayload } from "./types";

let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export function getCsrfToken(): string | null {
  return csrfToken;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, payload: ApiFailurePayload) {
    super(payload.message);
    this.name = "ApiError";
    this.status = status;
    this.code = payload.code;
    this.details = payload.details;
  }
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  raw?: BodyInit;
  headers?: Record<string, string>;
}

function notifyUnauthorized(): void {
  window.dispatchEvent(new CustomEvent("cfpress:unauthorized"));
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? "GET";
  const headers = new Headers(options.headers ?? {});
  let body: BodyInit | undefined;
  if (options.raw !== undefined) {
    body = options.raw;
  } else if (options.body !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(options.body);
  }
  if (method !== "GET" && csrfToken) {
    headers.set("x-cfpress-csrf", csrfToken);
  }

  const response = await fetch(path, {
    method,
    headers,
    credentials: "same-origin",
    ...(body !== undefined ? { body } : {}),
  });

  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  const envelope = payload as
    | { ok: true; data: T; requestId: string }
    | { ok: false; error: ApiFailurePayload; requestId: string }
    | null;

  if (!response.ok || !envelope || envelope.ok !== true) {
    if (response.status === 401) notifyUnauthorized();
    const failure = envelope && envelope.ok === false ? envelope.error : null;
    throw new ApiError(
      response.status,
      failure ?? {
        code: `http_${response.status}`,
        message: text ? text.slice(0, 300) : `Request failed with status ${response.status}`,
      },
    );
  }

  return envelope.data;
}

export async function apiBlob(path: string): Promise<Blob> {
  const response = await fetch(path, { credentials: "same-origin" });
  if (!response.ok) throw new ApiError(response.status, { code: "download_failed", message: "Download failed" });
  return response.blob();
}

export function downloadUrl(path: string, filename: string): void {
  const anchor = document.createElement("a");
  anchor.href = path;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}
