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

interface StepUpStatus {
  elevated: boolean;
  passkeys: boolean;
  emailAvailable: boolean;
  email: string;
  emailProvider: string;
}

/**
 * Re-authenticate the current owner session for a sensitive action. Passkeys
 * are preferred; email OTP is the fallback. The server decides which actions
 * require step-up and returns `step_up_required`.
 */
export async function requestStepUp(): Promise<void> {
  const status = await api<StepUpStatus>("/api/auth/step-up/status");
  if (status.elevated) return;

  if (status.passkeys) {
    try {
      const { startAuthentication } = await import("@simplewebauthn/browser");
      const options = await api<{
        challengeId: string;
        options: Parameters<typeof startAuthentication>[0]["optionsJSON"];
      }>("/api/auth/step-up/passkey/options", { method: "POST" });
      const response = await startAuthentication({ optionsJSON: options.options });
      await api("/api/auth/step-up/passkey/verify", {
        method: "POST",
        body: { challengeId: options.challengeId, response },
      });
      return;
    } catch (cause) {
      if (!status.emailAvailable) throw cause;
    }
  }

  if (!status.emailAvailable) {
    throw new ApiError(403, {
      code: "step_up_unavailable",
      message: "Add a passkey or configure email delivery before using this action.",
    });
  }

  await api("/api/auth/step-up/otp/request", { method: "POST" });
  const code = window.prompt(`Enter the 6-digit code sent to ${status.email}`);
  if (!code) {
    throw new ApiError(403, { code: "step_up_cancelled", message: "Re-authentication was cancelled" });
  }
  await api("/api/auth/step-up/otp/verify", { method: "POST", body: { code: code.trim() } });
}

/** Like api(), but transparently performs step-up and retries once. */
export async function apiSensitive<T>(path: string, options: RequestOptions = {}): Promise<T> {
  try {
    return await api<T>(path, options);
  } catch (cause) {
    if (cause instanceof ApiError && cause.code === "step_up_required") {
      await requestStepUp();
      return api<T>(path, options);
    }
    throw cause;
  }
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
