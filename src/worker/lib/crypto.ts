import type { Env } from "../env";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function randomId(prefix = ""): string {
  const id = crypto.randomUUID().replace(/-/g, "");
  return prefix ? `${prefix}_${id}` : id;
}

export function randomToken(bytes = 32): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return base64UrlEncode(buffer);
}

export function base64UrlEncode(input: Uint8Array | ArrayBuffer | string): string {
  const bytes =
    typeof input === "string"
      ? encoder.encode(input)
      : input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : input;
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlDecode(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  return base64UrlEncode(bytes);
}

export function base64ToBytes(value: string): Uint8Array {
  return base64UrlDecode(value);
}

export async function sha256Hex(value: string | Uint8Array | ArrayBuffer): Promise<string> {
  const data = typeof value === "string" ? encoder.encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256Base64Url(value: string | Uint8Array | ArrayBuffer): Promise<string> {
  const data = typeof value === "string" ? encoder.encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", data);
  return base64UrlEncode(digest);
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

export function utf8(value: string): Uint8Array {
  return encoder.encode(value);
}

export function fromUtf8(value: ArrayBuffer | Uint8Array): string {
  return decoder.decode(value);
}

async function importEncryptionKey(env: Env): Promise<CryptoKey> {
  const raw = env.CFPRESS_ENCRYPTION_KEY;
  if (!raw) throw new Error("CFPRESS_ENCRYPTION_KEY is not configured");
  let keyBytes: Uint8Array;
  try {
    keyBytes = base64UrlDecode(raw);
  } catch {
    keyBytes = encoder.encode(raw);
  }
  if (keyBytes.length !== 32) {
    const digest = await crypto.subtle.digest("SHA-256", keyBytes);
    keyBytes = new Uint8Array(digest);
  }
  return crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptSecret(env: Env, plaintext: string): Promise<string> {
  const key = await importEncryptionKey(env);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(plaintext),
  );
  return `v1.${base64UrlEncode(iv)}.${base64UrlEncode(ciphertext)}`;
}

export async function decryptSecret(env: Env, value: string): Promise<string> {
  if (!value.startsWith("v1.")) return value;
  const parts = value.split(".");
  if (parts.length !== 3) throw new Error("Invalid encrypted secret");
  const key = await importEncryptionKey(env);
  const iv = base64UrlDecode(parts[1] ?? "");
  const ciphertext = base64UrlDecode(parts[2] ?? "");
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return decoder.decode(plaintext);
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function escapeAttribute(value: string): string {
  return escapeHtml(value).replace(/`/g, "&#96;");
}
