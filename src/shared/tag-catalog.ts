/**
 * Single source of truth for CFPress template tags.
 *
 * Consumed by the Tags reference screen and by every AI Builder prompt so the
 * documented syntax and the generated syntax can never drift apart.
 */

export type TagKind =
  | "component"
  | "gallery"
  | "media"
  | "business"
  | "plugin"
  | "blog-list"
  | "blog-post";

export interface TagCatalogDefinition {
  kind: string;
  syntax: string;
  description: string;
  example: string;
  contexts: string[];
}

export const TAG_DEFINITIONS: TagCatalogDefinition[] = [
  {
    kind: "component",
    syntax: "{{component:slug}}",
    description: "Embeds a reusable component such as a header, footer, section, or CTA.",
    example: "{{component:main-header}}",
    contexts: ["Pages", "Posts", "Components"],
  },
  {
    kind: "gallery",
    syntax: "{{gallery:slug}}",
    description: "Embeds an image gallery from the gallery library.",
    example: "{{gallery:portfolio}}",
    contexts: ["Pages", "Posts", "Components"],
  },
  {
    kind: "media",
    syntax: "{{media:slug}}",
    description: "Renders a single image from the media library.",
    example: "{{media:hero-image}}",
    contexts: ["Pages", "Posts", "Components"],
  },
  {
    kind: "business",
    syntax: "{{business.field}}",
    description: "Outputs a field from the business profile (name, email, address, etc.).",
    example: "{{business.businessName}}",
    contexts: ["Pages", "Posts", "Components"],
  },
  {
    kind: "plugin",
    syntax: "{{plugin:shortcode}}",
    description: "Runs a shortcode provided by an installed, active plugin.",
    example: "{{plugin:contact-form}}",
    contexts: ["Pages", "Posts", "Components"],
  },
  {
    kind: "blog-list",
    syntax: "{{blog-list}}",
    description: "Embeds a grid of recent blog posts. No key is needed.",
    example: "{{blog-list}}",
    contexts: ["Pages", "Components"],
  },
  {
    kind: "blog-post",
    syntax: "{{blog-post:slug}}",
    description: "Embeds a single blog post by its slug.",
    example: "{{blog-post:my-first-post}}",
    contexts: ["Pages", "Posts", "Components"],
  },
];

/** Business profile fields that may be referenced as {{business.field}}. */
export const BUSINESS_FIELDS = [
  "businessType",
  "businessName",
  "ownerName",
  "tagline",
  "brandVoice",
  "yearEstablished",
  "address",
  "city",
  "state",
  "country",
  "mapEmbed",
  "email",
  "phone",
  "whatsapp",
  "workingHours",
] as const;

export type BusinessField = (typeof BUSINESS_FIELDS)[number];

export interface TagCheatSheet {
  components: string[];
  media: string[];
  galleries: string[];
  posts: string[];
  pluginShortcodes: string[];
  businessFields?: string[];
}

function bullet(values: string[], empty: string): string {
  return values.length ? values.map((value) => `  - ${value}`).join("\n") : `  - ${empty}`;
}

/**
 * Build the canonical tag instructions injected into every generation prompt.
 * Only slugs in `allowed` may be used; everything else is invalid.
 */
export function tagCheatSheet(allowed: TagCheatSheet): string {
  const business = allowed.businessFields ?? [...BUSINESS_FIELDS];
  return [
    "AVAILABLE TEMPLATE TAGS (use these and nothing else):",
    "{{component:slug}} — embed a reusable component",
    bullet(allowed.components, "No components are available yet."),
    "{{media:slug}} — render a single image",
    bullet(allowed.media, "No images are available yet."),
    "{{gallery:slug}} — embed an image gallery",
    bullet(allowed.galleries, "No galleries are available yet."),
    "{{blog-list}} — renders the latest posts with their own empty state",
    "{{blog-post:slug}} — embed one post",
    bullet(allowed.posts, "No posts are available yet."),
    "{{plugin:shortcode}} — run an installed plugin shortcode",
    bullet(allowed.pluginShortcodes, "No plugin shortcodes are available yet."),
    "{{business.field}} — insert a business profile value",
    bullet([...business], "No business fields."),
    "",
    "Tag rules:",
    "- Never invent a slug or shortcode. Use only the values listed above.",
    "- Never wrap {{blog-list}} or {{blog-post:slug}} in static fallback markup; they render their own content and empty state.",
    "- Do not use {{designTokens.*}}, {{appearance.*}}, or {{site.*}} — use CSS variables such as var(--cf-primary) instead.",
    "- Tags must use the exact form, e.g. {{component:main-header}} — no spaces around the colon.",
  ].join("\n");
}

/** Short reference list reused by the planner prompt. */
export function tagSyntaxSummary(): string {
  return TAG_DEFINITIONS.map((definition) => `- ${definition.syntax} — ${definition.description}`).join("\n");
}
