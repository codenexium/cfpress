import type { Env } from "../env";
import { randomId, sha256Hex } from "../lib/crypto";
import { first, now, run } from "../db/client";

export type ChallengeKind = "magic" | "otp" | "passkey-register" | "passkey-login" | "recovery";

export interface CreatedChallenge {
  id: string;
  secret: string;
  expiresAt: number;
}

export async function createChallenge(
  env: Env,
  input: {
    kind: ChallengeKind;
    secret: string;
    userId?: string | null;
    email?: string | null;
    payload?: unknown;
    ttlMs?: number;
  },
): Promise<CreatedChallenge> {
  const id = randomId("chl");
  const tokenHash = await sha256Hex(input.secret);
  const expiresAt = now() + (input.ttlMs ?? 10 * 60 * 1000);
  await run(
    env.DB,
    `INSERT INTO auth_challenges
      (id, kind, user_id, email, token_hash, challenge, payload, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.kind,
    input.userId ?? null,
    input.email?.toLowerCase() ?? null,
    tokenHash,
    input.kind.startsWith("passkey") ? input.secret : null,
    JSON.stringify(input.payload ?? {}),
    expiresAt,
    now(),
  );
  return { id, secret: input.secret, expiresAt };
}

export interface ChallengeRow {
  id: string;
  kind: ChallengeKind;
  user_id: string | null;
  email: string | null;
  token_hash: string | null;
  challenge: string | null;
  payload: string;
  attempts: number;
  expires_at: number;
  used_at: number | null;
  created_at: number;
}

export async function findChallengeBySecret(
  env: Env,
  kind: ChallengeKind,
  secret: string,
): Promise<ChallengeRow | null> {
  const hash = await sha256Hex(secret);
  return first<ChallengeRow>(
    env.DB,
    `SELECT * FROM auth_challenges
     WHERE kind = ? AND token_hash = ? AND used_at IS NULL AND expires_at > ?
     ORDER BY created_at DESC LIMIT 1`,
    kind,
    hash,
    now(),
  );
}

export async function findChallengeById(env: Env, id: string, kind: ChallengeKind): Promise<ChallengeRow | null> {
  return first<ChallengeRow>(
    env.DB,
    `SELECT * FROM auth_challenges WHERE id = ? AND kind = ? AND used_at IS NULL AND expires_at > ?`,
    id,
    kind,
    now(),
  );
}

export async function consumeChallenge(env: Env, id: string): Promise<boolean> {
  const result = await run(
    env.DB,
    "UPDATE auth_challenges SET used_at = ? WHERE id = ? AND used_at IS NULL",
    now(),
    id,
  );
  return (result.meta.changes ?? 0) > 0;
}

export async function incrementAttempts(env: Env, id: string): Promise<void> {
  await run(env.DB, "UPDATE auth_challenges SET attempts = attempts + 1 WHERE id = ?", id);
}

export function otpCode(): string {
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return String((buffer[0] ?? 0) % 1_000_000).padStart(6, "0");
}

export function recoveryCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const raw = [...bytes].map((byte) => byte.toString(36).padStart(2, "0")).join("").toUpperCase();
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

export async function replaceRecoveryCodes(env: Env, userId: string): Promise<string[]> {
  await run(env.DB, "DELETE FROM recovery_codes WHERE user_id = ?", userId);
  const codes = Array.from({ length: 10 }, () => recoveryCode());
  for (const code of codes) {
    const hash = await sha256Hex(code.toUpperCase());
    await run(
      env.DB,
      "INSERT INTO recovery_codes (id, user_id, code_hash, created_at) VALUES (?, ?, ?, ?)",
      randomId("rcv"),
      userId,
      hash,
      now(),
    );
  }
  return codes;
}

export async function consumeRecoveryCode(env: Env, userId: string, code: string): Promise<boolean> {
  const hash = await sha256Hex(code.trim().toUpperCase());
  const row = await first<{ id: string }>(
    env.DB,
    "SELECT id FROM recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL",
    userId,
    hash,
  );
  if (!row) return false;
  const result = await run(
    env.DB,
    "UPDATE recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL",
    now(),
    row.id,
  );
  return (result.meta.changes ?? 0) > 0;
}

export async function remainingRecoveryCodes(env: Env, userId: string): Promise<number> {
  const row = await first<{ count: number }>(
    env.DB,
    "SELECT COUNT(*) AS count FROM recovery_codes WHERE user_id = ? AND used_at IS NULL",
    userId,
  );
  return row?.count ?? 0;
}
