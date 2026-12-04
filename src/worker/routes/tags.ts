import type { Hono } from "hono";
import type { AppEnv } from "../env";
import { all } from "../db/client";
import { ok } from "../lib/response";
import { getBusinessProfile } from "../services/settings";

interface TagDefinition {
  kind: string;
  syntax: string;
  description: string;
  example: string;
  contexts: string[];
}

interface TagInventory {
  components: Array<{ slug: string; name: string }>;
  galleries: Array<{ slug: string; name: string }>;
  media: Array<{ slug: string; filename: string }>;
  posts: Array<{ slug: string; title: string }>;
  plugins: Array<{ slug: string; name: string; shortcodes: Array<{ name: string; description: string }> }>;
  businessFields: string[];
}

const DEFINITIONS: TagDefinition[] = [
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
    description: "Embeds a grid of the most recent published blog posts. No key is needed.",
    example: "{{blog-list}}",
    contexts: ["Pages", "Components"],
  },
  {
    kind: "blog-post",
    syntax: "{{blog-post:slug}}",
    description: "Embeds a single published blog post by its slug.",
    example: "{{blog-post:my-first-post}}",
    contexts: ["Pages", "Posts", "Components"],
  },
];

export function registerTagRoutes(app: Hono<AppEnv>): void {
  app.get("/api/admin/tag-reference", async (c) => {
    const [components, galleries, media, posts, pluginRows, business] = await Promise.all([
      all<{ slug: string; name: string }>(c.env.DB, "SELECT slug, name FROM components ORDER BY name ASC"),
      all<{ slug: string; name: string }>(c.env.DB, "SELECT slug, name FROM galleries ORDER BY name ASC"),
      all<{ slug: string; filename: string }>(c.env.DB, "SELECT slug, filename FROM media ORDER BY filename ASC"),
      all<{ slug: string; title: string }>(
        c.env.DB,
        "SELECT slug, title FROM blog_posts WHERE status = 'published' ORDER BY title ASC",
      ),
      all<{ slug: string; name: string; manifest_json: string }>(
        c.env.DB,
        "SELECT slug, name, manifest_json FROM plugins WHERE status = 'active' ORDER BY installed_at ASC",
      ),
      getBusinessProfile(c.env),
    ]);

    const plugins: TagInventory["plugins"] = [];
    for (const row of pluginRows) {
      try {
        const manifest = JSON.parse(row.manifest_json) as {
          shortcodes?: Array<{ name?: string; description?: string }>;
        };
        const shortcodes = (manifest.shortcodes ?? [])
          .map((shortcode) => ({
            name: String(shortcode.name ?? ""),
            description: String(shortcode.description ?? ""),
          }))
          .filter((shortcode) => shortcode.name);
        if (shortcodes.length > 0) {
          plugins.push({ slug: row.slug, name: row.name, shortcodes });
        }
      } catch {
        // Skip malformed manifests; install validation prevents this in normal use.
      }
    }

    const businessFields = Object.keys(business).filter(
      (field) => field !== "socials" && field !== "products",
    );

    const inventory: TagInventory = { components, galleries, media, posts, plugins, businessFields };
    return ok(c, { definitions: DEFINITIONS, inventory });
  });
}
