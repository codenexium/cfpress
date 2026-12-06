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

## Single-Owner Model

- CFPress has exactly one admin identity: the active `owner` row in `users`. Setup disables every other user row, and the session loader re-checks the owner on every request, so a disabled, deleted, or demoted account loses access immediately.
- Only the active owner may sign in (magic link, OTP, passkey, or recovery code) or authenticate with an API key.
- Plugin customers and members are **not** core users. They must never be stored in the `users` table, because any active row could otherwise be treated as an administrator.

## Step-Up Authentication

- Sensitive owner actions require a recent passkey or email-OTP re-authentication (`elevatedAt` within 10 minutes).
- Protected actions include security settings, recovery-code regeneration, API-key create/revoke, backup restore, update apply/rollback, and plugin install/upload/uninstall.
- API keys can never satisfy step-up; those routes are owner-session only. Successful sign-in and setup start a session already elevated.

## API Keys

- Scoped keys for MCP and programmatic access.
- Format: `cfp_<random>`.
- Stored hashed (SHA-256) in `api_keys` table, bound to `user_id`/`created_by` (the owner that created them) with an optional `expires_at`.
- A key only works while its bound owner is active. An unbound, expired, revoked, or orphaned key is rejected.
- Scopes: `content:read`, `content:write`, `media:read`, `media:write`, `plugins:read`, `plugins:write`, `settings:read`, `settings:write`, `ai:generate`, `backup:read`, `backup:write`, `update:read`, `update:write`.
- Admin routes are default-deny: an unknown route falls back to owner-session only. Key management, account identity, recovery codes, restores, update application, and plugin install/uninstall are never reachable with a bearer key.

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

### Trust model

- Updates are owner-session only and require a fresh step-up; an API key can never apply or roll back a release.
- Manifest and artifact URLs must be public HTTPS URLs. The outbound fetch helper refuses loopback/private/metadata hosts, IP literals, embedded credentials, and unsafe redirects, so a manifest cannot be used as an SSRF primitive.
- SHA-256 checksums are verified before deploy, but they prove integrity, not authorship. Keep `RELEASE_BASE_URL` (or the owner-supplied manifest URL) pinned to the official release origin you trust. If you self-host releases, treat that origin as part of your supply chain.
- Every apply takes a snapshot first and can be rolled back to the previous worker version, D1 time-travel point, and KV snapshot.

### Rollback

- **One-click**: `POST /api/admin/update/rollback` with `updateId`.
- Uses Cloudflare Workers version rollback + D1 Time Travel + KV snapshot restore.

## Plugin Sandboxing

- Plugins run as declarative manifests (no arbitrary JS execution in Worker).
- `schemaSql` validated against allowlist (CREATE/ALTER/INDEX only, `plg_*` prefix).
- D1 endpoints are limited to `plg_<slug>_*` tables. Insert/update may optionally declare a `fields` allowlist; when present, request bodies can only write those columns. Reserved columns (`id`, `created_at`, `updated_at`) are never writable.
- Shortcode HTML is rendered server-side; `<script>` stripped unless `allow_scripts` enabled on page.
- Admin views: `schema` (form) or `iframe` (sandboxed external).
- License verification on install + daily Cron.
- Webhook handlers only call public HTTPS URLs. Redirects are validated hop by hop, loopback/private/metadata hosts and IP literals are refused, and responses are not read into memory beyond their limit.
- Email handlers require a single valid recipient, strip CR/LF from the subject, and are rate-limited independently of other endpoints.
- Uploaded plugin ZIPs are inspected before decompression; oversized entries abort the install instead of being expanded.

### Customer and member identity

Declarative endpoints have only two auth modes: `public` and `admin`. There is no safe way for a plugin to own browser sessions for customers/members inside the core Worker, and those identities must never be written to the core `users` table. If a plugin needs customer accounts (e-commerce, bookings, memberships), run that identity/session/payment surface as a standalone service and call it from the plugin, or keep the plugin's customer records in its own `plg_*` tables without treating them as CFPress logins.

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