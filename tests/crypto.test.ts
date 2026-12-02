import { afterEach, describe, expect, it, vi } from "vitest";
import {
  base64ToBytes,
  base64UrlDecode,
  base64UrlEncode,
  constantTimeEqual,
  decryptSecret,
  encryptSecret,
  escapeAttribute,
  escapeHtml,
  randomId,
  sha256Base64Url,
  sha256Hex,
} from "../src/worker/lib/crypto";

describe("crypto", () => {
  it("round-trips base64url encoding", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    const encoded = base64UrlEncode(bytes);
    expect(encoded).not.toContain("+");
    expect(encoded).not.toContain("/");
    expect([...base64UrlDecode(encoded)]).toEqual([...bytes]);
  });

  it("round-trips base64 to bytes", () => {
    const original = "CFPress \u2014 test \u2713";
    const encoded = base64UrlEncode(original);
    const decoded = new TextDecoder().decode(base64ToBytes(encoded));
    expect(decoded).toBe(original);
  });

  it("generates prefixed random ids", () => {
    const id = randomId("page");
    expect(id.startsWith("page_")).toBe(true);
    expect(id.length).toBeGreaterThan(10);
  });

  it("compares strings in constant time", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
  });

  it("hashes strings to sha256 hex and base64url", async () => {
    const value = "hello";
    const hex = await sha256Hex(value);
    expect(hex).toMatch(/^[0-9a-f]{64}$/);
    const b64 = await sha256Base64Url(value);
    expect(b64).not.toContain("+");
    expect(b64).not.toContain("/");
  });

  it("escapes html and attributes", () => {
    expect(escapeHtml('<script>"x"&\'y\'</script>')).toBe(
      "&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/script&gt;",
    );
    expect(escapeAttribute("a`b")).toBe("a&#96;b");
  });
});