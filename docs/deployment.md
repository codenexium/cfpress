# Deployment

## 1-Click Deploy to Cloudflare

1. Push this repository to GitHub (root must contain `wrangler.jsonc` and `package.json`).
2. Click the **Deploy to Cloudflare** button in the README.
3. Authorize Cloudflare to create the Worker, D1 database, and KV namespace.
4. Set the required secrets in the Cloudflare dashboard:
   - `CFPRESS_ENCRYPTION_KEY` — 32-byte base64url key (generate with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`)
   - `SETUP_TOKEN` — one-time setup token (generate with `node -e "console.log(crypto.randomUUID()+crypto.randomUUID())"`)
5. Open the Worker URL, go to `/admin/setup`, and paste the `SETUP_TOKEN`.

## Manual Deploy (wrangler)

```bash
pnpm install
pnpm db:migrate:remote
pnpm deploy
```

Set secrets via `wrangler secret put`:

```bash
wrangler secret put CFPRESS_ENCRYPTION_KEY
wrangler secret put SETUP_TOKEN
```

## Custom Domain

1. In Cloudflare dashboard, add your domain to the Worker's **Routes** (e.g., `example.com/*`).
2. Add a CNAME record in DNS pointing your domain to the Worker.
3. In CFPress Admin → Settings → Account & Security, set the **Canonical Host** to your domain.
4. The Worker will 301-redirect all other hosts to the canonical host.

## Cache Rules for `/media/*`

Create a Cloudflare Cache Rule:

- **Match**: `starts_with(http.request.uri.path, "/media/")`
- **Cache eligibility**: Eligible for cache
- **Edge TTL**: 1 month
- **Browser TTL**: 1 week

This ensures media files are cached at the edge while content pages remain dynamic.

## Environment Variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `APP_ENV` | No | `production` | Environment name |
| `CFPRESS_VERSION` | No | `0.1.0` | Current version |
| `SITE_DEFAULT_LOCALE` | No | `en` | Default locale |
| `MARKETPLACE_BASE_URL` | No | `https://codenexium.com` | Plugin marketplace base URL |
| `RELEASE_BASE_URL` | No | `https://codenexium.com` | Auto-update manifest base URL |

## Bindings

| Binding | Type | Required | Purpose |
|---|---|---|---|
| `DB` | D1 | Yes | Primary database |
| `KV` | KV | Yes | Sessions, compiled HTML, media, plugin assets |
| `AI` | Workers AI | No | AI Builder (default provider) |
| `ASSETS` | Assets | Yes | Admin SPA static files |
| `EMAIL` | SendEmail | No | Cloudflare Email Service (requires custom domain) |

## Post-Deploy Checklist

- [ ] `/api/system/health` returns `status: "ok"`
- [ ] `/admin/` serves the React SPA
- [ ] Setup wizard completes
- [ ] Magic link or OTP login works (configure email provider in Settings → Email)
- [ ] Create and publish a test page
- [ ] Upload a media file
- [ ] Install a test plugin
- [ ] Export a backup
- [ ] Configure auto-update (Settings → Updates) if using releases