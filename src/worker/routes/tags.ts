import type { Hono } from "hono";
import type { AppEnv } from "../env";
import { all } from "../db/client";
import { ok } from "../lib/response";
import { BUSINESS_FIELDS, TAG_DEFINITIONS } from "../../shared/tag-catalog";

interface TagInventory {
  components: Array<{ slug: string; name: string }>;
  galleries: Array<{ slug: string; name: string }>;
  media: Array<{ slug: string; filename: string }>;
  posts: Array<{ slug: string; title: string }>;
  plugins: Array<{ slug: string; name: string; shortcodes: Array<{ name: string; description: string }> }>;
  businessFields: string[];
}

export function registerTagRoutes(app: Hono<AppEnv>): void {
  app.get("/api/admin/tag-reference", async (c) => {
    const [components, galleries, media, posts, pluginRows] = await Promise.all([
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

    const businessFields = [...BUSINESS_FIELDS];

    const inventory: TagInventory = { components, galleries, media, posts, plugins, businessFields };
    return ok(c, { definitions: TAG_DEFINITIONS, inventory });
  });
}
