# Run CFPress locally (and test plugin installation)

This guide runs the full stack locally — Worker, D1, KV, and the admin UI — with
Cloudflare bindings simulated by Wrangler. Nothing is deployed and no Cloudflare
login is needed.

Everything below runs from the `cfpress-main/` directory.

---

## Prerequisites

- Node.js 20 or newer
- pnpm (`corepack enable` if it is not installed)
- `.dev.vars` in `cfpress-main/` (it already exists in this repo; otherwise copy
  `.dev.vars.example` to `.dev.vars`)

---

## 1. Install dependencies and create the dev config (once)

```bash
cd cfpress-main
pnpm install
```

`pnpm dev:local` reads `wrangler.dev.jsonc`, which is gitignored (it enables
auto-login). If the file is missing, create it from the committed config:

```bash
cp wrangler.jsonc wrangler.dev.jsonc
```

Then add `"DEV_AUTO_LOGIN": "true"` inside the `"vars"` block of
`wrangler.dev.jsonc`. Optionally set `"remote": true` on the `ai` binding if you
want AI Builder to call Workers AI.

## 2. Create/upgrade the local D1 database (once, or after new migrations)

```bash
npx wrangler d1 migrations apply DB --local --config wrangler.dev.jsonc
```

Answer `y` when Wrangler asks to apply migrations.

> If migrations fail with errors like `duplicate column name`, the local state
> was created by an older/partial run. Reset it (see section 8) and re-apply.

## 3. Build the admin UI and start the dev server

```bash
pnpm dev:local
```

`dev:local` runs `pnpm build:admin && wrangler dev --config wrangler.dev.jsonc`.
If you prefer the individual commands:

```bash
pnpm build:admin
npx wrangler dev --config wrangler.dev.jsonc
```

Open: **http://localhost:8787/admin/plugins**

---

## 4. Local login is automatic

`wrangler.dev.jsonc` sets:

```jsonc
"vars": {
  "APP_ENV": "development",
  "DEV_AUTO_LOGIN": "true"
}
```

So `/admin/` opens directly as the local owner. The auto-login only activates
when `APP_ENV=development` **and** the host is `localhost`/`127.0.0.1`, and the
dev session is pre-elevated — which means the sensitive plugin ZIP upload works
locally **without a login or OTP step-up**.

> Note: `pnpm dev` / `pnpm dev:worker` use the committed `wrangler.jsonc`, which
> does **not** enable dev auto-login. Use `pnpm dev:local` for this workflow.

---

## 5. Test a plugin ZIP installation

1. Open http://localhost:8787/admin/plugins
2. Click **Upload** (or the upload/install action).
3. Choose `../plugin/contact-forms-plugin.zip` (built from `../plugin/contact-forms/`).
4. Confirm the dialog.

Expected result:

- A success toast: `Installed contact-forms v1.1.0`
- The plugin appears as `active`
- Server log shows `POST /api/admin/plugins/upload 201`

If something fails, the Wrangler terminal prints the stack trace. Upload
failures are also logged under `PLUGIN_UPLOAD_UNZIP_ERROR` or
`PLUGIN_UPLOAD_INSTALL_ERROR`.

> After editing files under `../plugin/contact-forms/`, rebuild
> `../plugin/contact-forms-plugin.zip` with `cfpress-plugin.json`, `admin/`, and `form.js`
> at the archive root. The old ZIP is not updated automatically.

---

## 6. Verify the install really landed

### Plugin row + schema

```bash
npx wrangler d1 execute DB --local --config wrangler.dev.jsonc \
  --command "SELECT slug, name, version, status FROM plugins;"

npx wrangler d1 execute DB --local --config wrangler.dev.jsonc \
  --command "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'plg_contact_forms_%';"
```

Expected:

- one row for `contact-forms` at version `1.1.0`
- tables `plg_contact_forms_forms` and `plg_contact_forms_submissions`

### KV assets

```bash
npx wrangler kv key list --local --config wrangler.dev.jsonc --binding KV --prefix plugin-admin:contact-forms
npx wrangler kv key list --local --config wrangler.dev.jsonc --binding KV --prefix plugin-asset:contact-forms
```

Expected keys include:

- `plugin-admin:contact-forms/index.html`
- `plugin-asset:contact-forms/form.js`

### Admin panel (iframe)

Open http://localhost:8787/admin/plugins/contact-forms

The plugin panel should render the Contact Forms admin UI from
`/_cfpress/plugin-admin/contact-forms/index.html` (Forms / Submissions /
Settings tabs), **not** the site's 404 page.

### Static plugin asset

```bash
curl -I http://localhost:8787/_cfpress/plugin-assets/contact-forms/form.js
```

Expected: `200` with `content-type: application/javascript`.

### Public plugin endpoints

```bash
curl -s http://localhost:8787/api/plugins/contact-forms/forms
```

Expected: `{"ok":true,"data":{"rows":[]},...}` (empty until a form row exists).

Create a form (admin endpoint, needs session + CSRF):

```bash
# Get session/CSRF
SESSION=$(curl -s -c /tmp/cookie.txt http://localhost:8787/api/auth/session)
CSRF=$(echo "$SESSION" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.csrf))")
curl -s -b /tmp/cookie.txt -X POST http://localhost:8787/api/plugins/contact-forms/forms \
  -H "content-type: application/json" -H "x-cfpress-csrf: $CSRF" \
  -d '{"slug":"contact","name":"Contact","description":"","settings":"{}"}'
```

Submit a test submission (required columns such as `id`, `reference_id`, and
`created_at` are filled by the table defaults; `form_id` uses the form **slug**):

```bash
curl -s -X POST http://localhost:8787/api/plugins/contact-forms/submit \
  -H "content-type: application/json" \
  -d '{"form_id":"contact","submitter_name":"Local","submitter_email":"local@example.com","payload":"{\"message\":\"hello\"}","ip":"","user_agent":"curl"}'
```

Expected: `{"ok":true,"data":{"inserted":true,...},...}`.

---

## 7. Optional: render the shortcode on a page

Create a page in the admin (Pages → New) whose content contains:

```text
{{plugin:contact-forms/contact-form}}
```

Publish it, then open it on `http://localhost:8787/<page-slug>`. The contact form
markup and its `form.js` asset should load.

To make the form render fields, insert a form row manually:

```bash
npx wrangler d1 execute DB --local --config wrangler.dev.jsonc \
  --command "INSERT INTO plg_contact_forms_forms (slug, name, description, settings) VALUES ('contact', 'Contact', '', '{}');"
```

---

## 8. Reset local state

Stop Wrangler (`Ctrl+C`), then remove the local persistence directory:

```bash
rm -rf .wrangler/state
# PowerShell: Remove-Item -Recurse -Force .wrangler\state
```

Re-apply migrations with the command from step 2. The next `/admin/` request
re-creates the local owner and default settings.

To remove only the plugin, delete it from the Plugins screen with **purge**
enabled (this drops its `plg_contact_forms_*` tables), or:

```bash
npx wrangler d1 execute DB --local --config wrangler.dev.jsonc \
  --command "DELETE FROM plugins WHERE slug='contact-forms';"
```

and remove its KV keys with
`npx wrangler kv key delete --local --config wrangler.dev.jsonc --binding KV "<key>"`.

---

## 9. Troubleshooting

| Symptom | Fix |
|---|---|
| Port 8787 already in use | `npx wrangler dev --config wrangler.dev.jsonc --port 8788` |
| Admin UI looks stale after code changes | Re-run `pnpm build:admin` (or restart `pnpm dev:local`) |
| Migrations fail with `duplicate column name` | Reset local state (section 8) and re-apply migrations |
| `/admin/` asks for setup or login | You are running `pnpm dev` instead of `pnpm dev:local`, or the request is not on `localhost` |
| Upload says `step_up_required` | Auto-login is not active; confirm `APP_ENV=development`, `DEV_AUTO_LOGIN=true`, and the URL host is `localhost` or `127.0.0.1` |
| Plugin panel shows the site 404 page | The stored manifest's `adminView.url` is wrong, or no KV assets exist. Delete the plugin with purge and re-upload the ZIP |
| `no such table: plg_...` | Migrations were not applied locally, or the plugin was installed outside this local DB; re-run step 2 and re-install |
| KV key list is empty | The upload used a JSON manifest (no assets). ZIP upload is what stores `plugin-admin:*` / `plugin-asset:*` keys |
| Plugin tables have the wrong columns after re-install | Delete the plugin with **purge** first; `CREATE TABLE IF NOT EXISTS` will not alter existing tables |

---

## 10. Local vs deployed

- Local uses the placeholder D1/KV IDs from `wrangler.dev.jsonc`, persisted under
  `.wrangler/state/`; it never touches production data.
- The deployed worker uses `wrangler.local.jsonc` and real D1/KV resources.
- `DEV_AUTO_LOGIN` is inert on deployed Workers because `APP_ENV` is
  `production` and the host is not loopback.
