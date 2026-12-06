import { AppError } from "./response";

const BLOCKED_HOSTS = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata",
  "metadata.google.internal",
  "instance-data",
  "169.254.169.254",
]);

const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".intranet",
  ".lan",
  ".home.arpa",
];

function isIpLiteral(hostname: string): boolean {
  // IPv4 (dotted quad) and IPv6 (any colon) literals are rejected wholesale:
  // a plugin should address services by name, never by raw address.
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return true;
  return hostname.includes(":");
}

/**
 * Validate a URL before an outbound request. Plugins can interpolate request
 * body values into webhook URLs, so the final URL is what matters. Only
 * HTTPS is allowed and loopback/private/metadata hosts are refused to blunt
 * SSRF attempts against the Worker's network position.
 */
export function assertSafeOutboundUrl(rawUrl: string, options: { allowHttp?: boolean } = {}): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new AppError(400, "invalid_url", "The outbound URL is not valid");
  }

  if (url.protocol !== "https:" && !(options.allowHttp && url.protocol === "http:")) {
    throw new AppError(400, "invalid_url", "Outbound requests must use HTTPS");
  }
  if (url.username || url.password) {
    throw new AppError(400, "invalid_url", "Outbound URLs may not contain credentials");
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname) throw new AppError(400, "invalid_url", "The outbound URL is missing a host");
  if (BLOCKED_HOSTS.has(hostname)) {
    throw new AppError(400, "invalid_url", "Outbound requests to this host are not allowed");
  }
  if (BLOCKED_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    throw new AppError(400, "invalid_url", "Outbound requests to private hosts are not allowed");
  }
  if (isIpLiteral(hostname)) {
    throw new AppError(400, "invalid_url", "Outbound requests to IP addresses are not allowed");
  }
  return url;
}

export interface OutboundFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  readBody?: boolean;
}

/**
 * Fetch a URL with SSRF validation applied to every hop, a timeout, and an
 * upper bound on the response body. Redirects are followed manually so a
 * server cannot bounce the Worker to an internal address.
 */
export async function fetchOutbound(
  rawUrl: string,
  options: OutboundFetchOptions = {},
): Promise<{ response: Response; bytes: Uint8Array | null; finalUrl: string }> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxBytes = options.maxBytes ?? 20 * 1024 * 1024;
  const maxRedirects = options.maxRedirects ?? 3;
  let current = assertSafeOutboundUrl(rawUrl);

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await fetch(current.toString(), {
      method: options.method ?? "GET",
      ...(options.headers ? { headers: options.headers } : {}),
      ...(options.body !== undefined ? { body: options.body } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new AppError(502, "bad_redirect", "The remote server sent an invalid redirect");
      current = assertSafeOutboundUrl(new URL(location, current).toString());
      continue;
    }

    if (options.readBody === false) {
      return { response, bytes: null, finalUrl: current.toString() };
    }

    if (response.body) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new AppError(413, "too_large", "The remote response is too large");
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return { response, bytes, finalUrl: current.toString() };
    }

    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) throw new AppError(413, "too_large", "The remote response is too large");
    return { response, bytes: buffer, finalUrl: current.toString() };
  }

  throw new AppError(502, "too_many_redirects", "The remote server redirected too many times");
}

const EMAIL_PATTERN =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

/** A single, well-formed email address with no header-injection characters. */
export function isSingleEmailAddress(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 320) return false;
  if (/[\r\n,;<>]/.test(trimmed)) return false;
  return EMAIL_PATTERN.test(trimmed);
}

/** Strip CR/LF so user input cannot inject additional mail headers. */
export function sanitizeMailHeader(value: string, maxLength: number): string {
  return value.replace(/[\r\n]+/g, " ").trim().slice(0, maxLength);
}
