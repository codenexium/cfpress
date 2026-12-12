# Plugin Specification

## `cfpress-plugin.json` Schema

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "required": ["slug", "name", "version", "author", "description"],
  "properties": {
    "slug": { "type": "string", "pattern": "^[a-z0-9-]+$", "maxLength": 64 },
    "name": { "type": "string", "maxLength": 120 },
    "version": { "type": "string", "pattern": "^\\d+\\.\\d+\\.\\d+(-[a-z0-9.]+)?$" },
    "author": { "type": "string", "maxLength": 120 },
    "description": { "type": "string", "maxLength": 500 },
    "licenseKey": { "type": "string" },
    "schemaSql": { "type": "string" },
    "endpoints": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["method", "path", "auth"],
        "properties": {
          "method": { "enum": ["GET", "POST", "PUT", "DELETE", "PATCH"] },
          "path": { "type": "string", "pattern": "^/" },
          "auth": { "enum": ["public", "admin"] },
          "turnstile": { "type": "boolean" },
          "handler": { "type": "object" }
        }
      }
    },
    "shortcodes": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["name", "html"],
        "properties": {
          "name": { "type": "string", "pattern": "^[a-z0-9-]+$" },
          "html": { "type": "string" },
          "css": { "type": "string" },
          "js": { "type": "string" },
          "description": { "type": "string" }
        }
      }
    },
    "sidebarMenu": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["label", "route"],
        "properties": {
          "label": { "type": "string" },
          "icon": { "type": "string" },
          "route": { "type": "string", "pattern": "^/" }
        }
      }
    },
    "adminView": {
      "type": "object",
      "properties": {
        "type": { "enum": ["schema", "iframe"] },
        "fields": {
          "type": "array",
          "items": {
            "type": "object",
            "required": ["name", "label", "type"],
            "properties": {
              "name": { "type": "string" },
              "label": { "type": "string" },
              "type": { "enum": ["text", "textarea", "number", "boolean", "select", "media", "richtext"] },
              "required": { "type": "boolean" },
              "options": { "type": "array", "items": { "type": "string" } },
              "default": {}
            }
          }
        },
        "submitEndpoint": { "type": "string" }
      }
    }
  }
}
```

## SQL Rules (`plg_*` Tables)

- All custom tables **must** be prefixed `plg_<slug>_` (e.g., `plg_contact_forms_submissions`).
- Allowed DDL:
  - `CREATE TABLE IF NOT EXISTS plg_<slug>_... (...)`
  - `CREATE INDEX IF NOT EXISTS ... ON plg_<slug>_... (...)`
  - `ALTER TABLE plg_<slug>_... ADD COLUMN ...`
- **Forbidden**: `DROP`, `TRUNCATE`, `ALTER TABLE ... DROP COLUMN`, `CREATE VIEW`, `CREATE TRIGGER`.
- Validation runs on install; invalid SQL aborts installation.

## Shortcodes

Format in page/component HTML: `{{plugin:<slug>/<shortcode-name>}}`.

Example: `{{plugin:testimonials/list}}`

Plugin tags may carry `name="value"` attributes after the key. Attribute values
may contain spaces or punctuation; quotes are optional for single-word values.

```html
{{plugin:whatsapp-pro/whatsapp-button label="Chat with us" style="pill" agent="sales"}}
```

Shortcode `html` can read them with:

- `{{plugin.attrs}}` — the complete map as JSON, escaped for an attribute.
- `{{plugin.attr.label}}` — one value, escaped for an attribute.
- `{{plugin.arg}}` — the existing colon argument (`{{plugin:slug/name:arg}}`).

Nested tags inside an attribute value are not supported. Attribute values are
capped at 500 characters and 20 attributes per tag.

The shortcode resolver:
1. Loads active plugins from DB.
2. Finds plugin by slug.
3. Finds shortcode by name.
4. Renders `html` + injects `css`/`js` into page.

## Endpoints

Auth modes are `public` (anyone) and `admin` (active owner session + CSRF). There is no per-customer identity in the declarative runtime.

Set `"sameOrigin": true` on an endpoint to reject requests whose `Origin` or
`Referer` names a different site. Same-origin requests that send neither header
are still allowed, and the endpoint rate limit applies as usual. This is useful
for public beacon endpoints that should not be callable from other domains.

```json
{
  "method": "POST",
  "path": "/track",
  "auth": "public",
  "sameOrigin": true,
  "handler": { "type": "d1", "operation": "insert", "table": "plg_example_events", "fields": ["event_date"] }
}
```

Handlers (simplified):

```json
{
  "type": "d1",
  "operation": "select|insert|insertMany|update|delete",
  "table": "plg_<slug>_items",
  "where": { "id": "?param" },
  "fields": ["name", "email"],
  "returning": "*"
}
```

### D1 writes

- `table` must start with `plg_<slug>_`.
- `where` and `values` are taken from the manifest, not the request.
- On `insert`/`update`, the request body may only write columns listed in `fields`. When `fields` is omitted (legacy manifests) any identifier-shaped body key is accepted. `id`, `created_at`, and `updated_at` are never writable.
- Use `fields` for every new plugin; it keeps a public form from writing columns it should not control.

### D1 bulk inserts

`insertMany` writes many rows in one D1 batch. The request body carries `rows`, an array of objects whose keys are filtered by the same `fields` allowlist:

```json
{
  "type": "d1",
  "operation": "insertMany",
  "table": "plg_<slug>_items",
  "fields": ["name", "email", "created_at"],
  "maxRows": 200,
  "ignoreConflicts": true,
  "allowSystemColumns": true,
  "auth": "admin"
}
```

- `rows` is capped at `maxRows` (default 100, max 500). The whole batch is one statement round trip, so imports are far cheaper than one request per row.
- `ignoreConflicts` uses `INSERT OR IGNORE`: rows that collide with an existing `UNIQUE` value are skipped. The response reports `{ inserted, skipped, rows }`.
- `allowSystemColumns` makes `id`, `created_at`, and `updated_at` writable so imports and restores can preserve identity and dates. It requires `auth: "admin"` and is refused at install time otherwise.

### D1 retention pruning

Append-only tables can declare a retention window. After each single-row
`insert`, rows older than the window are deleted. Both fields are required
together:

```json
{
  "type": "d1",
  "operation": "insert",
  "table": "plg_example_events",
  "fields": ["event_date", "created_at"],
  "pruneAfterDays": 90,
  "pruneColumn": "created_at"
}
```

The prune column must be an identifier. Pruning runs on the same request as the
insert, so keep an index on the prune column.

### KV

- Keys are namespaced under `plugin:<slug>:`; interpolated suffixes are capped at 500 characters.

### Email

- `to` must resolve to exactly one valid address. CR/LF is stripped from `subject`.
- Email handlers are rate-limited to 10 sends per 10 minutes per IP, in addition to the endpoint limit.

### Webhook

- The final interpolated URL must be HTTPS.
- Loopback, private, `.local`/`.internal` suffixed hosts, IP literals, and URLs with embedded credentials are refused.
- Redirects are checked hop by hop; responses are not buffered.

### AI

AI handlers run a prompt through the site's configured AI provider (Settings → AI). The provider API key never reaches the plugin or the browser.

```json
{
  "type": "ai",
  "prompt": "Summarize this enquiry for the owner: {{message}}",
  "system": "You are a concise assistant.",
  "mode": "json",
  "maxTokens": 2048,
  "temperature": 0.2
}
```

- `prompt` and `system` may contain `{{field}}` / `{{settings.*}}` templates.
- `mode` is `"json"` (default) or `"text"`. JSON responses are parsed and returned as `json`; malformed JSON fails the request.
- AI endpoints must use `"auth": "admin"`. Calls are rate-limited to 10 per 10 minutes per IP, on top of the endpoint limit.
- Results are logged to `ai_generations` with the plugin slug as the kind, so AI usage stays auditable.

### Customer accounts

If a plugin needs customers or members to log in, do not create them in the core `users` table. Run a standalone identity/session service (or keep read-only customer records in `plg_*` tables) and call it from the plugin. The declarative runtime deliberately cannot mint CFPress sessions for non-owner identities.

## Admin Views

- `schema`: Auto-generates a form from `fields`. Submits to `submitEndpoint`.
- `iframe`: Loads an external URL (for complex admin UIs).

### AI completion API for plugin admin UIs

Same-origin plugin admin UIs can call the host's generic completion endpoint directly instead of declaring an endpoint:

```
POST /api/admin/ai/complete
x-cfpress-csrf: <session csrf>
```

```json
{
  "prompt": "Draft a contact form for a wedding photographer",
  "system": "Return JSON only.",
  "mode": "json",
  "kind": "plugin:cn-form",
  "maxTokens": 1600,
  "temperature": 0.2
}
```

The response includes `text`, parsed `json`, `provider`, `model`, and token counts. `kind` is optional and labels the row in `ai_generations` (for example `plugin:cn-form`). The call uses the owner's active session and is rate-limited to 30 requests per 10 minutes per user. Use this when the plugin needs to review or edit AI output in the browser before saving; use an `ai` endpoint handler when the call belongs on the server.

## Marketplace Verification Contract

**Base URL**: `https://codenexium.com` (configurable via `MARKETPLACE_BASE_URL`)

**Endpoint**: `POST /api/v1/licenses/verify`

Request:
```json
{
  "pluginSlug": "testimonials",
  "licenseKey": "lic_...",
  "domain": "example.com",
  "version": "1.0.0"
}
```

Response:
```json
{
  "valid": true,
  "status": "active",
  "expiresAt": "2027-12-02T00:00:00Z",
  "features": ["updates", "support"]
}
```

The Worker verifies on install and daily via Cron. Invalid/expired licenses disable the plugin.

## Asset Serving

Assets (images, CSS, JS) are uploaded with the plugin ZIP and stored in KV.

- Admin UI files under `admin/` are served at `/_cfpress/plugin-admin/<slug>/<path>`.
- All other files are served at `/_cfpress/plugin-assets/<slug>/<path>`.

Both routes use a short `Cache-Control: public, max-age=300` (admin HTML is
`no-cache`) because reinstalling or upgrading a plugin rewrites the same KV
keys. Version-bump the file URL inside your shortcode when you need an
immediate refresh.

## Lifecycle

1. **Install**: Validate manifest → verify license → run `schemaSql` → insert into `plugins` table (status `active`).
2. **Enable/Disable**: Toggle `status` in `plugins` table (`active`/`disabled`).
3. **Update**: Re-run `schemaSql` (additive only) → update `version` and `manifest_json`.
4. **Uninstall**: Set `status = 'uninstalled'`. Data tables **retained** unless `purge=true` passed.

Installing, upgrading, enabling/disabling, or uninstalling a plugin bumps the
`published_version` of every published page and blog post. Plugin shortcodes
are expanded when a page is compiled into the KV page cache, so this forces
the next request to re-render with the current manifest instead of serving
stale compiled HTML.