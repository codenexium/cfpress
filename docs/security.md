# Security

## Authentication

### Passkeys (WebAuthn)

- Primary 2FA method. Uses `@simplewebauthn/server` + `@simplewebauthn/browser`.
- Credentials stored in `webauthn_credentials` table (public key, counter, transports).
- Registration: `POST /api/auth/passkey/register/options` → `POST /api/auth/passkey/register/verify`
- Login: `POST /api/auth/passkey/login/options` → `POST /api/auth/passkey/login/verify`
- Revoke: `DELETE /api/auth/passkey/:id` (session + CSRF required, scoped to the signed-in owner). Removing a passkey does not revoke active sessions. Removing the last one disables passkey sign-in until a replacement is registered; email, passcodes, and recovery codes remain available. The owner receives a security alert.

### Recovery Codes

- 10 single-use codes generated at setup. Hashed with SHA-256 before storage.
- `POST /api/auth/recovery/verify` consumes a code and creates a session.
- Regenerate in Admin → Settings → Account & Security.

### Magic Link / OTP

- Magic link: `POST /api/auth/magic/request` → email with token → `GET /api/auth/magic/verify?token=...`
- OTP: `POST /api/auth/otp/request` → `POST /api/auth/otp/verify`
- Tokens/challenges stored in `auth_challenges` with `token_hash` (SHA-256), expiry, and single-use enforcement.

### Sessions

- KV-backed sessions with 30-day default expiry (configurable).
- Session token in `cfpress_session` cookie (HttpOnly, Secure, SameSite=Lax).
- CSRF token in session object; sent via `x-cfpress-csrf` header for mutating requests.

### Account email

- Managed in Admin → Settings → Account & Security.
- The owner email is the sign-in address; the optional recovery email receives security notices but cannot be used to sign in.
- Changing either address requires a 6-digit code sent to the previous address **and** a code sent to the new address. Codes are SHA-256 hashed, single-use, valid for 10 minutes, limited to 5 attempts, and rate-limited.
- Changing the owner email updates the current session and revokes every other session. Both addresses receive a security alert after the change.
- In local development with `DEV_AUTO_LOGIN=true`, if no email provider is configured the codes are returned to the admin UI instead of being sent. This fallback is loopback-only and never active on a deployed Worker.

## Encryption at Rest

- `CFPRESS_ENCRYPTION_KEY`: 32-byte base64url key.
- AES-GCM-256 via Web Crypto API.
- Encrypts: email provider credentials, AI API keys, Cloudflare API tokens, plugin license keys.
- Ciphertext format: `v1.<iv>.<ciphertext>.<tag>` (base64url).

## API Keys

- Scoped keys for MCP and programmatic access.
- Format: `cfp_<random>`.
- Stored hashed (SHA-256) in `api_keys` table.
- Scopes: `content:read`, `content:write`, `media:read`, `media:write`, `plugins:read`, `plugins:write`, `ai:generate`, `backup:read`, `backup:write`, `admin:*`.

## Auto-Update Security

### Required Token Scopes (Cloudflare API Token)

- `Account > Workers Scripts > Edit`
- `Account > Workers KV Storage > Edit`
- `Account > D1 > Edit`
- `Account > Workers AI > Read` (optional)

### Update Flow

1. **Pre-update snapshot**: Export backup to KV (`snapshot:<updateId>`).
2. **Download**: Fetch `worker.mjs` + `assets.json` from `RELEASE_BASE_URL`.
3. **Verify**: SHA-256 checksum against `release.json`.
4. **Deploy**: `PUT https://api.cloudflare.com/client/v4/accounts/<account_id>/workers/scripts/<worker_name>` with `multipart/form-data` (worker + assets + bindings metadata).
5. **Migrate**: Run pending D1 migrations.
6. **Re-publish**: Rebuild KV HTML for all published pages.
7. **Record**: Insert into `update_history`.

### Rollback

- **One-click**: `POST /api/admin/update/rollback` with `updateId`.
- Uses Cloudflare Workers version rollback + D1 Time Travel + KV snapshot restore.

## Plugin Sandboxing

- Plugins run as declarative manifests (no arbitrary JS execution in Worker).
- `schemaSql` validated against allowlist (CREATE/ALTER/INDEX only, `plg_*` prefix).
- Shortcode HTML is rendered server-side; `<script>` stripped unless `allow_scripts` enabled on page.
- Admin views: `schema` (form) or `iframe` (sandboxed external).
- License verification on install + daily Cron.

## Headers

All responses include:

- `Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; ...`
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`
- `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload` (HTTPS only)

## Canonical Host Lock

- Configured in Settings → Account & Security.
- All requests to non-canonical hosts 301-redirect to canonical host.
- Prevents host-header injection and duplicate content.

## Secrets Management

- **Local dev**: `.dev.vars` (gitignored).
- **Production**: Cloudflare dashboard secrets or `wrangler secret put`.
- **Never commit** `.dev.vars`, `.env`, or real secrets to `wrangler.jsonc` vars.