import { z } from "zod";
import {
  AI_BUILD_LIMITS,
  API_SCOPES,
  AI_PROVIDERS,
  DEFAULT_AI_MODEL,
  DEFAULT_AI_SYSTEM_PROMPT,
  EMAIL_PROVIDERS,
  MAX_MEDIA_BYTES,
  MAX_PAGE_BYTES,
  MAX_PLUGIN_BYTES,
} from "./constants";
import {
  COLLECTION_ASPECT_RATIOS,
  COLLECTION_CAPTIONS,
  COLLECTION_HOVERS,
  COLLECTION_IMAGE_ACTIONS,
  COLLECTION_IMAGE_FITS,
  COLLECTION_LAYOUTS,
} from "./collection";

const slug = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, numbers, and hyphens");
const pathValue = z
  .string()
  .min(1)
  .max(240)
  .regex(/^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*)?$/, "Invalid path");
const urlValue = z.string().url().max(2048).or(z.literal(""));
const timestamp = z.number().int().nonnegative();

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  perPage: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().max(200).default(""),
});

export const setupSchema = z.object({
  setupToken: z.string().min(16).max(512),
  siteName: z.string().min(1).max(120),
  siteTagline: z.string().max(240).default(""),
  adminEmail: z.string().email().max(320),
  adminName: z.string().min(1).max(120).default("Site Owner"),
  siteUrl: urlValue.default(""),
  businessType: z.string().max(120).default(""),
  country: z.string().max(120).default(""),
});

export const businessProfileSchema = z.object({
  businessType: z.string().max(120).default(""),
  businessName: z.string().max(160).default(""),
  ownerName: z.string().max(160).default(""),
  tagline: z.string().max(240).default(""),
  brandVoice: z.string().max(500).default(""),
  yearEstablished: z.string().max(20).default(""),
  address: z.string().max(500).default(""),
  city: z.string().max(120).default(""),
  state: z.string().max(120).default(""),
  country: z.string().max(120).default(""),
  mapEmbed: z.string().max(20_000).default(""),
  email: z.string().email().or(z.literal("")).default(""),
  phone: z.string().max(80).default(""),
  whatsapp: z.string().max(80).default(""),
  workingHours: z.string().max(500).default(""),
  socials: z.record(z.string().max(80), z.string().url().or(z.literal(""))).default({}),
  products: z
    .array(
      z.object({
        name: z.string().min(1).max(160),
        category: z.string().max(120).default(""),
        price: z.string().max(80).default(""),
        description: z.string().max(2000).default(""),
        features: z.array(z.string().max(200)).max(30).default([]),
        ctaUrl: z.string().max(2048).default(""),
      }),
    )
    .max(200)
    .default([]),
});

export const appearanceSchema = z.object({
  containerWidth: z.string().max(40).default("1200px"),
  globalCss: z.string().max(200_000).default(""),
  fonts: z.array(z.string().max(200)).max(20).default([]),
  defaultHeaderComponent: slug.or(z.literal("")).default(""),
  defaultFooterComponent: slug.or(z.literal("")).default(""),
});

export const emailConfigSchema = z.object({
  provider: z.enum(EMAIL_PROVIDERS).default("none"),
  fromName: z.string().max(120).default("CFPress"),
  fromEmail: z.string().email().or(z.literal("")).default(""),
  replyTo: z.string().email().or(z.literal("")).default(""),
  apiKey: z.string().max(500).default(""),
  endpoint: urlValue.default(""),
  domain: z.string().max(255).default(""),
  smtpHost: z.string().max(255).default(""),
  smtpPort: z.coerce.number().int().min(1).max(65_535).default(587),
  smtpSecure: z.boolean().default(false),
  smtpUsername: z.string().max(255).default(""),
  smtpPassword: z.string().max(500).default(""),
});

export const aiConfigSchema = z.object({
  provider: z.enum(AI_PROVIDERS).default("workers-ai"),
  model: z.string().max(200).default(DEFAULT_AI_MODEL),
  apiKey: z.string().max(500).default(""),
  baseUrl: urlValue.default(""),
  systemPrompt: z.string().max(20_000).default(DEFAULT_AI_SYSTEM_PROMPT),
});

export const imageProviderSettingsSchema = z.object({
  unsplash: z
    .object({
      enabled: z.boolean().default(false),
      apiKey: z.string().max(500).default(""),
    })
    .default({ enabled: false, apiKey: "" }),
  pexels: z
    .object({
      enabled: z.boolean().default(false),
      apiKey: z.string().max(500).default(""),
    })
    .default({ enabled: false, apiKey: "" }),
  pixabay: z
    .object({
      enabled: z.boolean().default(false),
      apiKey: z.string().max(500).default(""),
    })
    .default({ enabled: false, apiKey: "" }),
});

export type ImageProviderSettings = z.infer<typeof imageProviderSettingsSchema>;

export const updateConfigSchema = z.object({
  manifestBaseUrl: urlValue.default("https://codenexium.com"),
  autoMinor: z.boolean().default(false),
  cloudflareAccountId: z.string().max(80).default(""),
  cloudflareApiToken: z.string().max(500).default(""),
  workerName: z.string().max(160).default(""),
});

export const securitySettingsSchema = z.object({
  sessionDays: z.coerce.number().int().min(1).max(365).default(30),
  canonicalHost: z.string().max(255).default(""),
});

const accountEmail = z.string().trim().max(320).email().transform((value) => value.toLowerCase());

export const emailChangeRequestSchema = z.object({
  type: z.enum(["primary", "recovery"]),
  action: z.enum(["change", "verify"]).default("change"),
  email: accountEmail.optional(),
});

export const emailChangeConfirmSchema = z.object({
  requestId: z.string().min(1).max(80),
  code: z.string().regex(/^\d{6}$/),
  previousCode: z.string().regex(/^\d{6}$/).optional(),
});

export const emailChangeCancelSchema = z.object({
  requestId: z.string().min(1).max(80),
});

export const pageInputSchema = z.object({
  title: z.string().min(1).max(240),
  slug,
  path: pathValue,
  html: z.string().max(MAX_PAGE_BYTES).default(""),
  css: z.string().max(500_000).default(""),
  excerpt: z.string().max(1000).default(""),
  seoTitle: z.string().max(240).default(""),
  seoDescription: z.string().max(500).default(""),
  ogImage: z.string().max(2048).default(""),
  status: z.enum(["draft", "published"]).default("draft"),
  template: z.enum(["page", "landing", "system"]).default("page"),
  includeHeader: z.boolean().default(true),
  includeFooter: z.boolean().default(true),
  allowScripts: z.boolean().default(false),
});

export const componentInputSchema = z.object({
  name: z.string().min(1).max(160),
  slug,
  type: z.enum(["header", "footer", "sidebar", "section", "carousel", "breadcrumb", "cta", "custom"]).default("section"),
  description: z.string().max(1000).default(""),
  html: z.string().max(MAX_PAGE_BYTES).default(""),
  css: z.string().max(500_000).default(""),
  includeInAi: z.boolean().default(true),
});

export const blogPostInputSchema = z.object({
  title: z.string().min(1).max(240),
  slug,
  path: pathValue,
  excerpt: z.string().max(1000).default(""),
  html: z.string().max(MAX_PAGE_BYTES).default(""),
  css: z.string().max(500_000).default(""),
  coverMediaId: z.string().max(80).default(""),
  categoryId: z.string().max(80).default(""),
  tagIds: z.array(z.string().max(80)).max(30).default([]),
  status: z.enum(["draft", "published"]).default("draft"),
  seoTitle: z.string().max(240).default(""),
  seoDescription: z.string().max(500).default(""),
  allowScripts: z.boolean().default(false),
  includeHeader: z.boolean().default(true),
  includeFooter: z.boolean().default(true),
});

export const taxonomyInputSchema = z.object({
  name: z.string().min(1).max(120),
  slug,
  description: z.string().max(1000).default(""),
});

/**
 * Visual configuration shared by galleries and the blog post list. Values are
 * clamped here so the renderer can treat them as trusted CSS inputs.
 */
export const collectionStyleSchema = z.object({
  layout: z.enum(COLLECTION_LAYOUTS).default("grid"),
  columns: z.coerce.number().int().min(1).max(6).default(3),
  gap: z.string().max(24).default("1rem"),
  aspectRatio: z.enum(COLLECTION_ASPECT_RATIOS).default("4/3"),
  imageFit: z.enum(COLLECTION_IMAGE_FITS).default("cover"),
  radius: z.string().max(24).default(""),
  captions: z.enum(COLLECTION_CAPTIONS).default("below"),
  hover: z.enum(COLLECTION_HOVERS).default("zoom"),
  imageAction: z.enum(COLLECTION_IMAGE_ACTIONS).default("lightbox"),
  customCss: z.string().max(20_000).default(""),
  aiPrompt: z.string().max(2_000).default(""),
});

export const gallerySettingsSchema = collectionStyleSchema;

export const blogListSettingsSchema = collectionStyleSchema.extend({
  heading: z.string().max(120).default("Latest articles"),
  showHeading: z.boolean().default(true),
  limit: z.coerce.number().int().min(1).max(24).default(6),
  showImage: z.boolean().default(true),
  showExcerpt: z.boolean().default(true),
  showDate: z.boolean().default(true),
  showCategory: z.boolean().default(false),
  showReadMore: z.boolean().default(true),
  emptyText: z.string().max(200).default("No published posts yet."),
});

export const collectionStyleRequestSchema = z.object({
  target: z.enum(["gallery", "blog-list"]),
  prompt: z.string().min(2).max(2_000),
  settings: z.record(z.string(), z.unknown()).optional(),
});

export const galleryInputSchema = z.object({
  name: z.string().min(1).max(160),
  slug,
  description: z.string().max(2000).default(""),
  // Kept for older API clients; `settings.layout` wins when both are present.
  layout: z.enum(COLLECTION_LAYOUTS).optional(),
  settings: collectionStyleSchema.partial().optional(),
  items: z
    .array(
      z.object({
        mediaId: z.string().min(1).max(80),
        caption: z.string().max(500).default(""),
        sortOrder: z.coerce.number().int().min(0).max(10_000).default(0),
      }),
    )
    .max(200)
    .default([]),
});

export const mediaMetadataSchema = z.object({
  altText: z.string().min(1).max(500),
  aiDescription: z.string().max(2000).default(""),
  filename: z.string().min(1).max(255),
  width: z.coerce.number().int().min(0).max(50_000).default(0),
  height: z.coerce.number().int().min(0).max(50_000).default(0),
});

export const mediaUploadSchema = z.object({
  slug,
  metadata: mediaMetadataSchema,
  dataUrl: z
    .string()
    .max(Math.ceil((MAX_MEDIA_BYTES * 4) / 3) + 1024)
    .regex(/^data:image\/(?:webp|png|jpeg);base64,/, "Only WebP, PNG, or JPEG images are accepted"),
  thumbnailDataUrl: z
    .string()
    .max(Math.ceil((MAX_MEDIA_BYTES * 4) / 3) + 1024)
    .regex(/^data:image\/(?:webp|png|jpeg);base64,/)
    .optional(),
});

export const apiKeyInputSchema = z.object({
  name: z.string().min(1).max(120),
  scopes: z.array(z.enum(API_SCOPES)).min(1),
  expiresInDays: z.coerce.number().int().min(1).max(3650).optional(),
});

export const settingsPatchSchema = z.object({
  key: z.enum([
    "site_name",
    "site_tagline",
    "site_description",
    "site_url",
    "canonical_host",
    "default_header_component",
    "default_footer_component",
    "business_profile",
    "email_config",
    "ai_config",
    "update_config",
    "appearance",
    "security",
  ]),
  value: z.unknown(),
});

export const aiGenerateSchema = z.object({
  kind: z.enum(["page", "component", "plugin", "alt-text", "content", "image"]),
  prompt: z.string().min(3).max(12_000),
  context: z.record(z.string(), z.unknown()).default({}),
  provider: z.enum(AI_PROVIDERS).optional(),
  model: z.string().max(200).optional(),
});

export const aiCompleteSchema = z.object({
  prompt: z.string().min(1).max(12_000),
  system: z.string().max(8_000).optional(),
  mode: z.enum(["text", "json"]).default("text"),
  context: z.record(z.string(), z.unknown()).default({}),
  // Optional caller label for the ai_generations audit log, e.g. "plugin:cn-form".
  kind: z.string().min(1).max(60).regex(/^[a-z0-9:_-]+$/).optional(),
  provider: z.enum(AI_PROVIDERS).optional(),
  model: z.string().max(200).optional(),
  maxTokens: z.coerce.number().int().min(1).max(8_192).optional(),
  temperature: z.coerce.number().min(0).max(2).optional(),
});

export const aiBuildOptionsSchema = z.object({
  images: z.boolean().default(true),
  blog: z.boolean().default(true),
  gallery: z.boolean().default(true),
  plugins: z.boolean().default(true),
  applyDesign: z.boolean().default(true),
  fillBusiness: z.boolean().default(true),
  publish: z.boolean().default(false),
  contentMode: z.enum(["add", "replace"]).default("add"),
  maxPages: z.coerce.number().int().min(1).max(AI_BUILD_LIMITS.maxPages).default(AI_BUILD_LIMITS.maxPages),
});

export const aiBuildCreateSchema = z.object({
  instruction: z.string().min(3).max(12_000),
  options: aiBuildOptionsSchema.default(aiBuildOptionsSchema.parse({})),
});

export type AiBuildOptionsInput = z.infer<typeof aiBuildOptionsSchema>;

export const designTokenSchema = z.object({
  tokenKey: z.string().min(1).max(80).regex(/^[a-z0-9-]+$/),
  value: z.string().min(1).max(2000),
  category: z.enum(["color", "font", "layout", "custom"]).default("color"),
});

export const pluginShortcodeSchema = z.object({
  name: z.string().min(1).max(80).regex(/^[a-z0-9-]+$/),
  description: z.string().max(1000).default(""),
  html: z.string().max(MAX_PLUGIN_BYTES).default(""),
  css: z.string().max(MAX_PLUGIN_BYTES).default(""),
  js: z.string().max(MAX_PLUGIN_BYTES).default(""),
});

export const pluginEndpointSchema = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("POST"),
  path: z.string().regex(/^\/[a-z0-9/_:-]*$/),
  auth: z.enum(["public", "admin"]).default("public"),
  turnstile: z.boolean().default(false),
  // Reject requests whose Origin/Referer names another site. Same-origin
  // requests with neither header are still allowed; the endpoint rate limit
  // remains the backstop.
  sameOrigin: z.boolean().optional(),
  handler: z
    .discriminatedUnion("type", [
      z.object({
        type: z.literal("d1"),
        operation: z.enum(["select", "insert", "insertMany", "update", "delete"]),
        table: z.string(),
        columns: z.array(z.string()).max(50).default([]),
        where: z.record(z.string(), z.string()).default({}),
        values: z.record(z.string(), z.unknown()).default({}),
        // Optional allowlist of columns a request body may write. When omitted
        // any identifier-shaped body key is accepted (legacy manifests).
        fields: z.array(z.string()).max(50).default([]),
        limit: z.coerce.number().int().min(1).max(500).default(50),
        orderBy: z.string().max(80).default(""),
        // Optional allowlists used by runtime paging/search/sort. Request bodies
        // may only name columns declared here.
        searchColumns: z.array(z.string()).max(20).default([]),
        sortableColumns: z.array(z.string()).max(20).default([]),
        // Bulk inserts (`insertMany`) execute one statement per row in a single
        // D1 batch. Rows are supplied in the request body (`rows`).
        maxRows: z.coerce.number().int().min(1).max(500).default(100),
        // `INSERT OR IGNORE` for bulk imports: rows that collide with an existing
        // UNIQUE value are skipped instead of failing the whole batch.
        ignoreConflicts: z.boolean().default(false),
        // Import/restore endpoints may need to preserve primary keys and
        // timestamps. This is only allowed for admin endpoints.
        allowSystemColumns: z.boolean().default(false),
        // Optional retention policy for append-only tables (analytics, logs).
        // After an insert, rows older than this many days are removed.
        pruneAfterDays: z.coerce.number().int().min(0).max(3650).optional(),
        pruneColumn: z.string().max(40).optional(),
      }),
      z.object({
        type: z.literal("kv"),
        operation: z.enum(["get", "put", "delete"]),
        key: z.string().min(1).max(500),
        value: z.unknown().optional(),
        ttl: z.coerce.number().int().min(60).max(31_536_000).optional(),
      }),
      z.object({
        type: z.literal("email"),
        to: z.string().max(320),
        subject: z.string().max(240),
        html: z.string().max(100_000),
        // Optional Reply-To (may contain templates). Invalid/empty values are
        // dropped rather than failing the send.
        replyTo: z.string().max(320).default(""),
        // Optional settings flag (for example `settings.notifyOwner`) that must
        // be truthy for the message to be sent.
        enabledWhen: z.string().max(120).default(""),
      }),
      z.object({
        type: z.literal("webhook"),
        // May contain {{settings.*}} / {{field}} templates. The resolved URL is
        // validated as https:// at send time; empty means "skip".
        url: z.string().max(2048).default(""),
        body: z.record(z.string(), z.unknown()).default({}),
        enabledWhen: z.string().max(120).default(""),
      }),
      z.object({
        type: z.literal("turnstile"),
        verifyUrl: z.string().url().max(2048).default("https://challenges.cloudflare.com/turnstile/v0/siteverify"),
      }),
      z.object({
        type: z.literal("ai"),
        prompt: z.string().min(1).max(12_000),
        system: z.string().max(8_000).default(""),
        mode: z.enum(["text", "json"]).default("json"),
        maxTokens: z.coerce.number().int().min(1).max(4_096).default(2_048),
        temperature: z.coerce.number().min(0).max(2).default(0.2),
      }),
      z.object({
        type: z.literal("response"),
        status: z.coerce.number().int().min(200).max(599).default(200),
        body: z.unknown().default({ ok: true }),
      }),
    ])
    .default({ type: "response", status: 200, body: { ok: true } }),
});

export const pluginManifestSchema = z.object({
  slug,
  name: z.string().min(1).max(160),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/),
  author: z.string().max(160).default(""),
  description: z.string().max(2000).default(""),
  icon: z.string().max(200).default("puzzle"),
  licenseKey: z.string().max(500).optional(),
  sidebarMenu: z
    .array(
      z.object({
        label: z.string().min(1).max(80),
        icon: z.string().max(80).default("puzzle"),
        route: z.string().regex(/^\/[a-z0-9/_-]*$/),
      }),
    )
    .max(10)
    .default([]),
  schemaSql: z.string().max(MAX_PLUGIN_BYTES).default(""),
  endpoints: z.array(pluginEndpointSchema).max(100).default([]),
  shortcodes: z.array(pluginShortcodeSchema).max(50).default([]),
  adminView: z
    .discriminatedUnion("type", [
      z.object({ type: z.literal("none") }),
      z.object({
        type: z.literal("schema"),
        title: z.string().max(160).default("Plugin"),
        fields: z
          .array(
            z.object({
              name: z.string().max(80),
              label: z.string().max(120),
              type: z.enum(["text", "textarea", "number", "checkbox", "select", "email", "url"]),
              options: z.array(z.string().max(120)).max(50).default([]),
              required: z.boolean().default(false),
            }),
          )
          .max(100)
          .default([]),
        submitEndpoint: z.string().max(500).default(""),
      }),
      z.object({
        type: z.literal("iframe"),
        url: z.string().max(2048),
        height: z.coerce.number().int().min(200).max(4000).default(720),
      }),
    ])
    .default({ type: "none" }),
  aiInstructions: z.string().max(4000).default(""),
  settings: z.record(z.string(), z.unknown()).default({}),
});

export const pluginInstallSchema = z.object({
  manifest: pluginManifestSchema,
  licenseKey: z.string().max(500).default(""),
  source: z.enum(["upload", "marketplace", "ai"]).default("upload"),
});

export const licenseVerifySchema = z.object({
  slug: z.string().min(1).max(120),
  version: z.string().min(1).max(40),
  licenseKey: z.string().min(1).max(500),
  siteUrl: z.string().max(2048),
});

export const releaseManifestSchema = z.object({
  version: z.string().min(1).max(40),
  changelog: z.string().max(20_000).default(""),
  worker_url: z.string().url(),
  assets_manifest_url: z.string().url(),
  migrations: z.array(z.string().max(500)).default([]),
  sha256: z.object({
    worker: z.string().regex(/^[a-f0-9]{64}$/i),
    assets: z.string().regex(/^[a-f0-9]{64}$/i).or(z.literal("")),
  }),
  min_version: z.string().max(40).default(""),
  published_at: z.string().max(80).default(""),
});

export const updateApplySchema = z.object({
  manifest: releaseManifestSchema,
  confirm: z.literal(true),
});

export const backupRestoreSchema = z.object({
  archive: z.record(z.string(), z.unknown()),
  overwrite: z.boolean().default(false),
});

export const mcpToolCallSchema = z.object({
  name: z.string().min(1).max(120),
  arguments: z.record(z.string(), z.unknown()).default({}),
});

export const previewTokenSchema = z.object({
  pageId: z.string().min(1).max(80),
  expiresAt: timestamp,
});

export type SetupInput = z.infer<typeof setupSchema>;
export type PageInput = z.infer<typeof pageInputSchema>;
export type ComponentInput = z.infer<typeof componentInputSchema>;
export type BlogPostInput = z.infer<typeof blogPostInputSchema>;
export type GalleryInput = z.infer<typeof galleryInputSchema>;
export type GallerySettingsInput = z.infer<typeof gallerySettingsSchema>;
export type BlogListSettingsInput = z.infer<typeof blogListSettingsSchema>;
export type MediaUploadInput = z.infer<typeof mediaUploadSchema>;
export type PluginManifest = z.infer<typeof pluginManifestSchema>;
export type BusinessProfile = z.infer<typeof businessProfileSchema>;
export type Appearance = z.infer<typeof appearanceSchema>;
export type EmailConfig = z.infer<typeof emailConfigSchema>;
export type AiConfig = z.infer<typeof aiConfigSchema>;
export type UpdateConfig = z.infer<typeof updateConfigSchema>;
export type ReleaseManifest = z.infer<typeof releaseManifestSchema>;
