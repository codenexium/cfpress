import type { ApiScope } from "../../shared/constants";

export type AdminAccessRule =
  | { kind: "session" }
  | { kind: "scope"; scope: ApiScope };

function isWriteMethod(method: string): boolean {
  return !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
}

export function adminAccessRule(method: string, pathname: string): AdminAccessRule {
  // Owner-session only: identity, credential, and key management.
  if (pathname.startsWith("/api/admin/api-keys")) return { kind: "session" };
  if (pathname === "/api/admin/recovery-codes") return { kind: "session" };
  if (pathname.startsWith("/api/admin/account/")) return { kind: "session" };

  // Destructive or code-executing actions never run from an automation key.
  if (pathname.startsWith("/api/admin/backup/restore")) return { kind: "session" };
  if (pathname === "/api/admin/update/apply" || pathname === "/api/admin/update/rollback") {
    return { kind: "session" };
  }
  if (pathname === "/api/admin/plugins/install" || pathname === "/api/admin/plugins/upload") {
    return { kind: "session" };
  }
  if (method.toUpperCase() === "DELETE" && /^\/api\/admin\/plugins\/[^/]+$/.test(pathname)) {
    return { kind: "session" };
  }

  const write = isWriteMethod(method);

  if (pathname === "/api/admin/dashboard" || pathname === "/api/admin/activity") {
    return { kind: "scope", scope: "settings:read" };
  }

  if (pathname.startsWith("/api/admin/settings") || pathname === "/api/admin/email-logs") {
    return { kind: "scope", scope: write ? "settings:write" : "settings:read" };
  }

  if (pathname.startsWith("/api/admin/appearance") || pathname.startsWith("/api/admin/design-tokens")) {
    return { kind: "scope", scope: write ? "settings:write" : "settings:read" };
  }

  if (pathname === "/api/admin/plugins-nav" || pathname.startsWith("/api/admin/plugins")) {
    return { kind: "scope", scope: write ? "plugins:write" : "plugins:read" };
  }

  if (pathname.startsWith("/api/admin/media")) {
    return { kind: "scope", scope: write ? "media:write" : "media:read" };
  }

  if (pathname.startsWith("/api/admin/backup")) {
    return { kind: "scope", scope: write ? "backup:write" : "backup:read" };
  }

  if (pathname.startsWith("/api/admin/update")) {
    return { kind: "scope", scope: write ? "update:write" : "update:read" };
  }

  if (pathname.startsWith("/api/admin/ai/builds/") && (pathname.endsWith("/publish") || pathname.endsWith("/rollback"))) {
    return { kind: "scope", scope: "content:write" };
  }

  if (pathname.startsWith("/api/admin/ai/")) {
    return { kind: "scope", scope: "ai:generate" };
  }

  if (pathname === "/api/admin/style/ai") {
    return { kind: "scope", scope: "ai:generate" };
  }

  if (pathname.startsWith("/api/admin/blog-list")) {
    return { kind: "scope", scope: write ? "content:write" : "content:read" };
  }

  if (pathname === "/api/admin/tag-reference") {
    return { kind: "scope", scope: "content:read" };
  }

  if (
    pathname.startsWith("/api/admin/pages") ||
    pathname.startsWith("/api/admin/components") ||
    pathname.startsWith("/api/admin/blogs") ||
    pathname.startsWith("/api/admin/categories") ||
    pathname.startsWith("/api/admin/tags") ||
    pathname.startsWith("/api/admin/galleries")
  ) {
    return { kind: "scope", scope: write ? "content:write" : "content:read" };
  }

  // Default deny for API keys on unknown admin routes.
  return { kind: "session" };
}
