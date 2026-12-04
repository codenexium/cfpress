export const APP_NAME = "CFPress";
export const APP_VENDOR = "Code Nexium";
export const APP_VERSION = "0.1.0";
export const DEFAULT_LOCALE = "en";
export const DEFAULT_MARKETPLACE_BASE_URL = "https://codenexium.com";
export const LICENSE_VERIFY_PATH = "/api/v1/licenses/verify";
export const DEFAULT_RELEASE_BASE_URL = "https://codenexium.com";

export const SESSION_COOKIE = "cfpress_session";
export const CSRF_COOKIE = "cfpress_csrf";
export const CSRF_HEADER = "x-cfpress-csrf";
export const SESSION_PREFIX = "session:";
export const MEDIA_PREFIX = "media:";
export const HTML_PREFIX = "html:";
export const PREVIEW_PREFIX = "preview:";
export const PLUGIN_ASSET_PREFIX = "plugin-asset:";

export const RESERVED_PATHS = new Set([
  "/admin",
  "/admin/",
  "/api",
  "/api/",
  "/media",
  "/media/",
  "/_cfpress",
  "/_cfpress/",
  "/sitemap.xml",
  "/robots.txt",
  "/rss.xml",
  "/feed.xml",
  "/favicon.ico",
]);

export const RESERVED_SLUGS = new Set([
  "admin",
  "api",
  "media",
  "_cfpress",
  "sitemap",
  "robots",
  "rss",
  "feed",
  "login",
  "logout",
  "setup",
]);

export const ADMIN_ROLES = ["owner", "admin"] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const API_SCOPES = [
  "content:read",
  "content:write",
  "media:read",
  "media:write",
  "plugins:read",
  "plugins:write",
  "settings:read",
  "settings:write",
  "ai:generate",
  "backup:read",
  "backup:write",
  "update:read",
  "update:write",
] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export const EMAIL_PROVIDERS = [
  "none",
  "cloudflare",
  "resend",
  "brevo",
  "mailgun",
  "postmark",
  "webhook",
  "smtp",
] as const;
export type EmailProvider = (typeof EMAIL_PROVIDERS)[number];

export const AI_PROVIDERS = ["workers-ai", "openai", "anthropic", "gemini"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export interface AiProviderPreset {
  label: string;
  baseUrl: string;
  model: string;
  systemPrompt: string;
  apiKeyHint: string;
  baseUrlHint: string;
}

export const AI_PROVIDER_PRESETS: Record<AiProvider, AiProviderPreset> = {
  "workers-ai": {
    label: "Workers AI",
    baseUrl: "",
    model: "@cf/google/gemma-4-26b-a4b-it",
    systemPrompt:
      "You are CFPress AI, an expert assistant for a Cloudflare-native CMS. Generate clean, accessible, responsive HTML/CSS that works with CFPress components, shortcodes, and design tokens. Prefer semantic markup, mobile-first layouts, and clear content structure. When returning structured output, follow the requested schema exactly.",
    apiKeyHint: "Not needed for Workers AI.",
    baseUrlHint: "Workers AI uses the bound AI binding; no base URL is required.",
  },
  openai: {
    label: "OpenAI-compatible",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4.1-mini",
    systemPrompt:
      "You are CFPress AI, an expert assistant for a Cloudflare-native CMS. Generate clean, accessible, responsive HTML/CSS that works with CFPress components, shortcodes, and design tokens. Prefer semantic markup, mobile-first layouts, and clear content structure. When returning structured output, follow the requested schema exactly.",
    apiKeyHint: "Used only on the server and encrypted at rest.",
    baseUrlHint: "Use any OpenAI-compatible chat completions base URL.",
  },
  anthropic: {
    label: "Anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-sonnet-4-5",
    systemPrompt:
      "You are CFPress AI, an expert assistant for a Cloudflare-native CMS. Generate clean, accessible, responsive HTML/CSS that works with CFPress components, shortcodes, and design tokens. Prefer semantic markup, mobile-first layouts, and clear content structure. When returning structured output, follow the requested schema exactly.",
    apiKeyHint: "Used only on the server and encrypted at rest.",
    baseUrlHint: "Anthropic uses its fixed Messages API endpoint.",
  },
  gemini: {
    label: "Gemini API",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-2.5-flash",
    systemPrompt:
      "You are CFPress AI, an expert assistant for a Cloudflare-native CMS. Generate clean, accessible, responsive HTML/CSS that works with CFPress components, shortcodes, and design tokens. Prefer semantic markup, mobile-first layouts, and clear content structure. When returning structured output, follow the requested schema exactly.",
    apiKeyHint: "Create a Google AI Studio API key. It is encrypted at rest.",
    baseUrlHint: "Google AI Studio Generative Language API base URL.",
  },
};

export const DEFAULT_AI_MODEL = AI_PROVIDER_PRESETS["workers-ai"].model;
export const DEFAULT_IMAGE_MODEL = "@cf/stabilityai/stable-diffusion-xl-base-1.0";
export const DEFAULT_AI_SYSTEM_PROMPT =
  "You are CFPress AI, an expert assistant for a Cloudflare-native CMS. Generate clean, accessible, responsive HTML/CSS that works with CFPress components, shortcodes, and design tokens. Prefer semantic markup, mobile-first layouts, and clear content structure. When returning structured output, follow the requested schema exactly.";

export const PLUGIN_TABLE_PREFIX = "plg_";
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
export const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
export const MAX_PLUGIN_BYTES = 512 * 1024;
export const MAX_REVISIONS = 20;
export const MAX_MCP_BODY_BYTES = 1024 * 1024;

/** Safety caps for a single AI Builder run. */
export const AI_BUILD_LIMITS = {
  maxPages: 12,
  maxComponents: 16,
  maxMedia: 12,
  maxGalleries: 4,
  maxPosts: 8,
  maxPlugins: 2,
  maxSteps: 90,
} as const;

/** One-click starters shown on the AI Builder landing view. */
export const AI_BUILD_TEMPLATES = [
  {
    key: "portfolio",
    label: "Portfolio",
    instruction:
      "Build a polished portfolio for an independent product designer. Include a striking home page, selected work gallery, about page, services, and a contact page.",
  },
  {
    key: "saas",
    label: "SaaS",
    instruction:
      "Build a modern marketing site for a B2B SaaS product. Include home with feature sections, pricing, about, blog with three launch articles, and a contact page.",
  },
  {
    key: "local",
    label: "Local business",
    instruction:
      "Build a warm, trustworthy website for a local family restaurant. Include home, menu, gallery, about, and contact with opening hours.",
  },
  {
    key: "agency",
    label: "Agency",
    instruction:
      "Build a bold creative agency website with home, work gallery, services, team, and contact pages, plus a short journal with two articles.",
  },
  {
    key: "blog",
    label: "Publication",
    instruction:
      "Build an editorial website for an independent publication. Include home with a featured story, a blog with four articles, an about page, and a contact page.",
  },
  {
    key: "nonprofit",
    label: "Nonprofit",
    instruction:
      "Build an approachable nonprofit website with home, mission, programs, gallery, and donate/contact pages.",
  },
] as const;

export const DEFAULT_DESIGN_TOKENS = {
  primary: "#4F46E5",
  "primary-dark": "#4338CA",
  slate: "#0F172A",
  muted: "#64748B",
  surface: "#FFFFFF",
  background: "#F8FAFC",
  border: "#E2E8F0",
  success: "#059669",
  danger: "#DC2626",
  "font-sans": "Inter, ui-sans-serif, system-ui, sans-serif",
  "font-display": "Inter, ui-sans-serif, system-ui, sans-serif",
  radius: "0.75rem",
  container: "1200px",
} as const;

export const ADMIN_NAV = [
  { key: "dashboard", label: "Dashboard", path: "/admin" },
  { key: "view-site", label: "View Site", path: "/admin/view-site" },
  { key: "pages", label: "Pages", path: "/admin/pages" },
  { key: "components", label: "Components", path: "/admin/components" },
  { key: "blogs", label: "Blogs", path: "/admin/blogs" },
  { key: "gallery", label: "Gallery", path: "/admin/gallery" },
  { key: "media", label: "Media", path: "/admin/media" },
  { key: "plugins", label: "Plugins", path: "/admin/plugins" },
  { key: "appearance", label: "Appearance", path: "/admin/appearance" },
  { key: "settings", label: "Settings", path: "/admin/settings" },
] as const;

export const BRAND = {
  name: APP_NAME,
  vendor: APP_VENDOR,
  slate: "#0F172A",
  indigo: "#4F46E5",
  tagline: "Cloudflare-native publishing",
} as const;
