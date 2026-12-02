import type { Env } from "../env";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfter: number;
}

/**
 * Small fixed-window limiter backed by KV. It is deliberately conservative:
 * login flows are also single-use at the database layer.
 */
export async function rateLimit(
  env: Env,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const bucket = Math.floor(nowSeconds / windowSeconds);
  const kvKey = `rate:${key}:${bucket}`;
  const existing = Number((await env.KV.get(kvKey)) ?? "0");
  const next = existing + 1;
  if (next <= limit) {
    await env.KV.put(kvKey, String(next), { expirationTtl: windowSeconds + 5 });
    return { allowed: true, remaining: Math.max(0, limit - next), retryAfter: 0 };
  }
  const retryAfter = (bucket + 1) * windowSeconds - nowSeconds;
  return { allowed: false, remaining: 0, retryAfter };
}
