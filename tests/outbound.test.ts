import { describe, expect, it } from "vitest";
import { assertSafeOutboundUrl, isSingleEmailAddress, sanitizeMailHeader } from "../src/worker/lib/outbound";
import { AppError } from "../src/worker/lib/response";

describe("outbound URL validation", () => {
  it("allows ordinary public HTTPS URLs", () => {
    expect(assertSafeOutboundUrl("https://example.com/hooks/order").hostname).toBe("example.com");
    expect(assertSafeOutboundUrl("https://api.example.co.uk:8443/x").port).toBe("8443");
  });

  it("rejects non-HTTPS schemes", () => {
    expect(() => assertSafeOutboundUrl("http://example.com")).toThrow(AppError);
    expect(() => assertSafeOutboundUrl("file:///etc/passwd")).toThrow(AppError);
  });

  it("rejects loopback, private, metadata, and IP-literal hosts", () => {
    for (const url of [
      "https://localhost/hook",
      "https://app.localhost/hook",
      "https://metadata.google.internal/hook",
      "https://service.internal/hook",
      "https://printer.local/hook",
      "https://127.0.0.1/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/hook",
    ]) {
      expect(() => assertSafeOutboundUrl(url), url).toThrow(AppError);
    }
  });

  it("rejects URLs carrying credentials", () => {
    expect(() => assertSafeOutboundUrl("https://user:pass@example.com/hook")).toThrow(AppError);
  });
});

describe("email validation", () => {
  it("accepts a single normal address", () => {
    expect(isSingleEmailAddress("owner@example.com")).toBe(true);
    expect(isSingleEmailAddress("first.last+tag@sub.example.co")).toBe(true);
  });

  it("rejects header injection, multiple recipients, and malformed input", () => {
    for (const value of [
      "owner@example.com\r\nBcc: victim@example.com",
      "owner@example.com\nBcc: victim@example.com",
      "a@example.com, b@example.com",
      "a@example.com; b@example.com",
      "not-an-email",
      "<a@example.com>",
    ]) {
      expect(isSingleEmailAddress(value), JSON.stringify(value)).toBe(false);
    }
  });

  it("strips CR/LF from header values", () => {
    expect(sanitizeMailHeader("Hello\r\nBcc: victim@example.com", 240)).toBe("Hello Bcc: victim@example.com");
  });
});
