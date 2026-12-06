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

The shortcode resolver:
1. Loads active plugins from DB.
2. Finds plugin by slug.
3. Finds shortcode by name.
4. Renders `html` + injects `css`/`js` into page.

## Endpoints

Auth modes are `public` (anyone) and `admin` (active owner session + CSRF). There is no per-customer identity in the declarative runtime.

Handlers (simplified):

```json
{
  "type": "d1",
  "operation": "select|insert|update|delete",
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

### KV

- Keys are namespaced under `plugin:<slug>:`; interpolated suffixes are capped at 500 characters.

### Email

- `to` must resolve to exactly one valid address. CR/LF is stripped from `subject`.
- Email handlers are rate-limited to 10 sends per 10 minutes per IP, in addition to the endpoint limit.

### Webhook

- The final interpolated URL must be HTTPS.
- Loopback, private, `.local`/`.internal` suffixed hosts, IP literals, and URLs with embedded credentials are refused.
- Redirects are checked hop by hop; responses are not buffered.

### Customer accounts

If a plugin needs customers or members to log in, do not create them in the core `users` table. Run a standalone identity/session service (or keep read-only customer records in `plg_*` tables) and call it from the plugin. The declarative runtime deliberately cannot mint CFPress sessions for non-owner identities.

## Admin Views

- `schema`: Auto-generates a form from `fields`. Submits to `submitEndpoint`.
- `iframe`: Loads an external URL (for complex admin UIs).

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

Assets (images, CSS, JS) are uploaded with the plugin ZIP and stored in KV under `/api/plugins/<slug>/assets/*`. Served publicly with immutable cache headers.

## Lifecycle

1. **Install**: Validate manifest → verify license → run `schemaSql` → insert into `plugins` table (status `active`).
2. **Enable/Disable**: Toggle `status` in `plugins` table (`active`/`disabled`).
3. **Update**: Re-run `schemaSql` (additive only) → update `version` and `manifest_json`.
4. **Uninstall**: Set `status = 'uninstalled'`. Data tables **retained** unless `purge=true` passed.