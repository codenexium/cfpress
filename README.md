# CFPress

> A 100% Cloudflare-native, theme-free, AI-native CMS.

CFPress is a modern publishing platform built entirely on Cloudflare Workers, D1, KV, and Workers AI. It replaces WordPress with a developer-first approach: no PHP, no monolithic runtime, no theme constraints.

**Deploy to Cloudflare (primary):**
[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/codenexium/cfpress)

---

## Why CFPress?

| Traditional CMS | CFPress |
|---|---|
| PHP + MySQL + Redis | Workers + D1 + KV + Workers AI |
| Themes + templates | Components + tags + design tokens |
| Plugins in PHP | Declarative plugins (SQL + endpoints + shortcodes) |
| Manual deploy | Git push → CI → auto-deploy + migrations |
| No AI built-in | AI Builder: complete sites, pages, components, plugins, alt text |

---

## Quick Start (local)

```bash
pnpm install
cp .dev.vars.example .dev.vars   # edit with your secrets
pnpm db:migrate:local            # applies migrations to local D1
pnpm dev                         # runs wrangler dev + vite admin build
```

Open http://localhost:8787 — you'll be redirected to `/admin/setup`. Paste the `SETUP_TOKEN` from your `.dev.vars` to create the owner account.

For a no-login dev loop (including testing plugin ZIP uploads), see
[LOCAL-DEV.md](LOCAL-DEV.md).

### Local development without login (optional)

When iterating locally you can skip magic links, passcodes, and passkeys:

1. Copy `wrangler.jsonc` to `wrangler.dev.jsonc` (`wrangler.dev.jsonc` is gitignored).
2. Keep `"APP_ENV": "development"` and add `"DEV_AUTO_LOGIN": "true"` under `vars`.
3. Run `pnpm build:admin && npx wrangler dev --config wrangler.dev.jsonc`.

`/admin/` then opens as the local owner, and a fresh local database is set up automatically. The flag only activates when `APP_ENV=development` **and** the request host is loopback, and it is never present in the committed config — so deployed sites always require authentication.

### Workers AI in local dev (optional)

Workers AI has no local simulator. To exercise AI Builder locally, set `"remote": true` on the AI binding in your gitignored `wrangler.dev.jsonc`:

```jsonc
"ai": { "binding": "AI", "remote": true }
```

Only inference calls reach Cloudflare (and count against your account's AI usage); D1, KV, and assets stay local. Wrangler uses your `wrangler login` credentials. Alternatively, configure an OpenAI, Gemini, or Anthropic API key in **Settings → AI**, which works locally without remote bindings.

---

## Architecture

```
src/
  worker/          # Hono API (routes, services, middleware)
  admin/           # React 19 SPA (pages, components, AI Builder)
  shared/          # Types, schemas, constants, tag grammar
  lib/             # crypto, css (UnoCSS), html, rate-limit
migrations/
  0001_init.sql    # D1 schema (all tables, indexes)
tests/             # vitest (workers pool)
```

**Key design decisions:**
- **D1 version pointer + KV compiled HTML** for instant-consistency publishing
- **UnoCSS (preset-wind4)** for Tailwind-compatible CSS at the edge
- **Additive-first migrations** before deploy
- **Browser-streamed ZIP backups** (content + media + users + plugins)
- **MCP at `/api/mcp`** (stateless Streamable HTTP, API-key scoped)
- **AI generation → drafts only** (explicit publish step)

---

## Admin Screens

| Screen | Path | Features |
|---|---|---|
| Dashboard | `/admin/` | Stats, activity, AI page generator |
| Pages | `/admin/pages` | List, editor, preview, revisions, publish/unpublish |
| Components | `/admin/components` | Reusable blocks, AI generation |
| Blogs | `/admin/blogs` | Posts, categories, tags, AI content |
| Gallery | `/admin/gallery` | Grid/masonry/carousel with media picker |
| Media | `/admin/media` | Upload (canvas thumbnail), AI alt-text |
| Plugins | `/admin/plugins` | Upload ZIP/JSON, validate, license, AI generator |
| Appearance | `/admin/appearance` | Design tokens, global CSS, fonts, header/footer slots |
| Settings | `/admin/settings` | Site, Business, Account & Security, Email, AI, Backup, Updates, API keys |
| AI Builder | `/admin/ai` | Plan and build complete sites; recent generations history |

---

## CLI Commands

```bash
pnpm dev              # wrangler dev + admin build
pnpm dev:local        # wrangler dev with wrangler.dev.jsonc (auto-login, no setup)
pnpm build            # migrations + admin build
pnpm build:release    # full release bundle (worker.mjs + assets.json + release.json + SHA256SUMS.txt)
pnpm deploy           # migrate remote D1 + wrangler deploy
pnpm typecheck        # worker + admin TypeScript
pnpm test             # vitest (unit + E2E via @cloudflare/vitest-pool-workers)
pnpm db:migrate:local # local D1 migrations
pnpm db:migrate:remote# remote D1 migrations
pnpm format           # prettier
```

---

## Documentation

- [Deployment](docs/deployment.md) — 1-click Deploy to Cloudflare, custom domain DNS, cache rules
- [Plugin Specification](docs/plugin-spec.md) — `cfpress-plugin.json` schema, `plg_*` SQL rules, shortcodes, marketplace contract
- [Security](docs/security.md) — passkeys, recovery codes, encryption keys, auto-update token scopes

---

## Configuration

### Required Worker Secrets (`.dev.vars` / Cloudflare Dashboard)

| Secret | Purpose |
|---|---|
| `CFPRESS_ENCRYPTION_KEY` | 32-byte base64url key for AES-GCM secrets |
| `SETUP_TOKEN` | One-time token to initialize the site |
| `CFPRESS_VERSION` | Current version (updated by CI on tag) |

### Optional Bindings

| Binding | Type | Notes |
|---|---|---|
| `AI` | Workers AI | Required for AI Builder (default provider) |
| `EMAIL` | SendEmail | Cloudflare Email Service (requires custom domain) |
| `SEND_EMAIL` | EmailMessage | Alternative email binding |

### Settings (stored in D1, editable in Admin)

- **Site**: name, tagline, description, URL, canonical host
- **Business profile**: type, name, owner, brand voice, address, socials, products
- **Email**: provider (none/cloudflare/resend/brevo/mailgun/postmark/webhook/smtp), credentials
- **AI**: provider (workers-ai/openai/anthropic), model, API key, system prompt
- **Updates**: manifest base URL, auto minor/patch, Cloudflare account/token/worker
- **Security**: session days, canonical host
- **Appearance**: tokens, global CSS, fonts, default header/footer components

---

## Plugin System

Plugins are declarative JSON manifests with optional ZIP assets. Place plugin source at `../plugin/<slug>/` (outside `cfpress-main/`), build a ZIP, and upload via **Admin → Plugins**.

Example manifest (`../plugin/contact-forms/cfpress-plugin.json` — v1.1.0):

```json
{
  "slug": "contact-forms",
  "name": "Contact Forms",
  "version": "1.1.0",
  "schemaSql": "-- Contact Forms plugin tables\nCREATE TABLE IF NOT EXISTS plg_contact_forms_forms (\n  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),\n  slug TEXT NOT NULL UNIQUE,\n  name TEXT NOT NULL,\n  description TEXT DEFAULT '',\n  settings TEXT NOT NULL DEFAULT '{}',\n  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),\n  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)\n);\n\nCREATE TABLE IF NOT EXISTS plg_contact_forms_submissions (\n  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),\n  form_id TEXT NOT NULL,\n  reference_id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(8)))),\n  submitter_name TEXT NOT NULL DEFAULT '',\n  submitter_email TEXT NOT NULL DEFAULT '',\n  payload TEXT NOT NULL DEFAULT '{}',\n  ip TEXT NOT NULL DEFAULT '',\n  user_agent TEXT NOT NULL DEFAULT '',\n  status TEXT NOT NULL DEFAULT 'new',\n  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)\n);\n\nCREATE INDEX IF NOT EXISTS idx_plg_contact_forms_submissions_form_id ON plg_contact_forms_submissions(form_id);\nCREATE INDEX IF NOT EXISTS idx_plg_contact_forms_submissions_status ON plg_contact_forms_submissions(status);\nCREATE INDEX IF NOT EXISTS idx_plg_contact_forms_submissions_created_at ON plg_contact_forms_submissions(created_at DESC);\n",
  "endpoints": [
    { "method": "POST", "path": "/submit", "auth": "public", "handler": { "type": "d1", "operation": "insert", "table": "plg_contact_forms_submissions", "fields": ["form_id", "submitter_name", "submitter_email", "payload", "ip", "user_agent"], "values": { "status": "new" } } },
    { "method": "GET", "path": "/forms", "auth": "public", "handler": { "type": "d1", "operation": "select", "table": "plg_contact_forms_forms", "columns": ["id", "slug", "name", "description", "settings", "created_at", "updated_at"], "where": {}, "limit": 100, "orderBy": "created_at DESC" } },
    { "method": "GET", "path": "/forms/:slug", "auth": "public", "handler": { "type": "d1", "operation": "select", "table": "plg_contact_forms_forms", "columns": ["id", "slug", "name", "description", "settings", "created_at", "updated_at"], "where": { "slug": ":slug" }, "limit": 1 } },
    { "method": "POST", "path": "/forms", "auth": "admin", "handler": { "type": "d1", "operation": "insert", "table": "plg_contact_forms_forms", "fields": ["slug", "name", "description", "settings"], "values": {} } },
    { "method": "DELETE", "path": "/forms/:slug", "auth": "admin", "handler": { "type": "d1", "operation": "delete", "table": "plg_contact_forms_forms", "where": { "slug": ":slug" } } },
    { "method": "GET", "path": "/submissions", "auth": "admin", "handler": { "type": "d1", "operation": "select", "table": "plg_contact_forms_submissions", "columns": ["id", "form_id", "reference_id", "submitter_name", "submitter_email", "status", "created_at"], "where": {}, "limit": 100, "orderBy": "created_at DESC" } },
    { "method": "GET", "path": "/submissions/:id", "auth": "admin", "handler": { "type": "d1", "operation": "select", "table": "plg_contact_forms_submissions", "columns": ["id", "form_id", "reference_id", "submitter_name", "submitter_email", "payload", "ip", "user_agent", "status", "created_at"], "where": { "id": ":id" }, "limit": 1 } },
    { "method": "POST", "path": "/submissions/:id/status", "auth": "admin", "handler": { "type": "d1", "operation": "update", "table": "plg_contact_forms_submissions", "fields": ["status"], "where": { "id": ":id" } } },
    { "method": "DELETE", "path": "/submissions", "auth": "admin", "handler": { "type": "d1", "operation": "delete", "table": "plg_contact_forms_submissions", "where": { "form_id": ":form_id" } } },
    { "method": "GET", "path": "/settings", "auth": "admin", "handler": { "type": "kv", "operation": "get", "key": "settings" } },
    { "method": "POST", "path": "/settings", "auth": "admin", "handler": { "type": "kv", "operation": "put", "key": "settings" } }
  ],
  "shortcodes": [
    { "name": "contact-form", "description": "Render a contact form. Renders the form matching its slug, or your first form. Example: {{plugin:contact-forms/contact-form}}", "html": "<div class=\"cf-contact-form-wrapper\" id=\"cf-contact-form\" data-form-slug=\"contact\">\n  <div class=\"cf-contact-form-loading\">Loading form...</div>\n  <div class=\"cf-contact-form-content\" style=\"display:none\"></div>\n  <div class=\"cf-contact-form-success\" style=\"display:none\">\n    <div class=\"cf-contact-form-message\">Thank you! Your message has been sent.</div>\n  </div>\n  <div class=\"cf-contact-form-error\" style=\"display:none\">\n    <div class=\"cf-contact-form-message cf-contact-form-error-msg\">Failed to send. Please try again.</div>\n  </div>\n</div>\n<script src=\"/_cfpress/plugin-assets/contact-forms/form.js\" data-form-slug=\"contact\"></script>", "css": ".cf-contact-form-wrapper{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:640px;margin:0 auto;padding:1rem}.cf-contact-form-loading{color:var(--cf-muted);font-size:0.9rem}.cf-contact-form-content{margin-top:1rem}.cf-contact-form{display:flex;flex-direction:column;gap:0.75rem;background:var(--cf-surface);border:1px solid var(--cf-border);border-radius:0.75rem;padding:1.5rem}.cf-contact-form label{font-size:0.85rem;font-weight:600;color:var(--cf-slate);margin-bottom:0.25rem;display:block}.cf-contact-form input, .cf-contact-form textarea, .cf-contact-form select{width:100%;padding:0.6rem 0.8rem;border:1px solid var(--cf-border);border-radius:0.5rem;background:var(--cf-background);color:var(--cf-slate);font-size:0.9rem;box-sizing:border-box}.cf-contact-form input:focus, .cf-contact-form textarea:focus, .cf-contact-form select:focus{outline:none;border-color:var(--cf-primary)}.cf-contact-form button{background:var(--cf-primary);color:#fff;border:none;border-radius:0.5rem;padding:0.75rem 1.5rem;font-size:0.9rem;font-weight:600;cursor:pointer}.cf-contact-form button:hover{opacity:0.9}.cf-contact-form .cf-field-row{display:grid;grid-template-columns:1fr 1fr;gap:1rem}@media (max-width:640px){.cf-contact-form .cf-field-row{grid-template-columns:1fr}}.cf-contact-form-message{padding:1rem;background:var(--cf-success);color:#fff;border-radius:0.5rem;margin-top:1rem}.cf-contact-form-error-msg{background:var(--cf-danger);color:#fff}", "js": "" }
  ],
  "sidebarMenu": [
    { "label": "Forms", "icon": "mail", "route": "/forms" },
    { "label": "Submissions", "icon": "inbox", "route": "/submissions" },
    { "label": "Settings", "icon": "settings", "route": "/settings" }
  ],
  "adminView": { "type": "iframe", "url": "/_cfpress/plugin-admin/contact-forms/index.html", "height": 720 }
}
```

**Rules:**
- Tables must be prefixed `plg_<slug>_` (enforced)
- Only `CREATE TABLE/INDEX IF NOT EXISTS` and `ALTER TABLE ADD COLUMN` allowed
- Assets served from KV under `/api/plugins/<slug>/assets/*`
- Admin views: `schema` (form) or `iframe` (external)
- Public `GET /forms` enables shortcode to discover the first form
- `id` / `reference_id` / `created_at` / `updated_at` use SQLite defaults so public inserts satisfy NOT NULL

**Rules:**
- Tables must be prefixed `plg_<slug>_` (enforced)
- Only `CREATE TABLE/INDEX IF NOT EXISTS` and `ALTER TABLE ADD COLUMN` allowed
- Assets served from KV under `/api/plugins/<slug>/assets/*`
- Admin views: `schema` (form) or `iframe` (external)

---

## Backup & Restore

Export: `GET /api/admin/backup/export?format=zip` → `.cfpress-backup.zip`

Contents:
- Core tables: pages, posts, components, media, galleries, users, settings, plugins, api_keys, activity_log
- Plugin tables: all `plg_*` data
- Media files: base64 in ZIP, or referenced by KV key in JSON

Restore: `POST /api/admin/backup/restore` (multipart `file` field) → re-publishes published pages.

Snapshots: `POST /api/admin/backup/snapshot` stores in KV; one-click rollback.

---

## Auto-Updates

1. Enable in Settings → Updates: set Cloudflare Account ID, API Token, Worker Name
2. Auto minor/patch cron runs daily at 03:17 UTC
3. On update: pre-update snapshot → verify SHA-256 → deploy via Workers API → run migrations → re-publish
4. One-click rollback from Update history

**Release manifest** (`release.json`):
```json
{
  "version": "0.2.0",
  "changelog": "Added X, fixed Y",
  "worker_url": "https://example.com/worker.mjs",
  "assets_manifest_url": "https://example.com/assets.json",
  "migrations": ["0002_add_x.sql"],
  "sha256": { "worker": "...", "assets": "..." },
  "min_version": "0.1.0",
  "published_at": "2026-12-02T00:00:00Z"
}
```

---

## MCP (Model Context Protocol)

HTTP/SSE at `/api/mcp`, authenticated via `Authorization: Bearer cfp_...` (API key with scopes).

Tools: `get_site_context`, `list_pages`, `create_page`, `publish_page`, `list_components`, `create_component`, `list_blog_posts`, `create_blog_post`, `publish_blog_post`, `list_media`, `list_plugins`, `generate_content`.

Scopes: `content:read/write`, `media:read`, `plugins:read`, `ai:generate`.

---

## License

MIT © Code Nexium