import type { Env } from "../env";
import type { ReleaseManifest } from "../../shared/schemas";
import { releaseManifestSchema } from "../../shared/schemas";
import { DEFAULT_RELEASE_BASE_URL } from "../../shared/constants";
import { AppError } from "../lib/response";
import { all, first, getSetting, logActivity, now, run, setSetting } from "../db/client";
import { decryptSecret, randomId, sha256Hex } from "../lib/crypto";
import { fetchOutbound } from "../lib/outbound";
import { unzipSync } from "fflate";
import { getUpdateConfig, siteUrl } from "./settings";
import { createSnapshot, loadSnapshot, restoreArchive } from "./backup";
import { publishEverything } from "./publish";
import { sendEmail } from "./email";

export type UpdateType = "major" | "minor" | "patch" | "none";

export interface ReleaseCheck {
  currentVersion: string;
  manifest: ReleaseManifest;
  updateAvailable: boolean;
  updateType: UpdateType;
}

function parseVersion(value: string): { core: number[]; prerelease: string } {
  const clean = value.trim().replace(/^v/i, "");
  const [core, ...rest] = clean.split("-");
  const parts = (core ?? "0").split(".").map((part) => {
    const parsed = Number.parseInt(part, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  });
  while (parts.length < 3) parts.push(0);
  return { core: parts, prerelease: rest.join("-") };
}

export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (let index = 0; index < 3; index += 1) {
    const diff = (a.core[index] ?? 0) - (b.core[index] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (a.prerelease === b.prerelease) return 0;
  if (!a.prerelease) return 1;
  if (!b.prerelease) return -1;
  return a.prerelease > b.prerelease ? 1 : -1;
}

export function updateType(current: string, next: string): UpdateType {
  if (compareVersions(next, current) <= 0) return "none";
  const a = parseVersion(current).core;
  const b = parseVersion(next).core;
  if ((b[0] ?? 0) !== (a[0] ?? 0)) return "major";
  if ((b[1] ?? 0) !== (a[1] ?? 0)) return "minor";
  return "patch";
}

export async function manifestUrl(env: Env): Promise<string> {
  const config = await getUpdateConfig(env);
  const base = (config.manifestBaseUrl || env.RELEASE_BASE_URL || DEFAULT_RELEASE_BASE_URL).replace(/\/$/, "");
  return `${base}/release.json`;
}

export async function fetchReleaseManifest(env: Env, overrideUrl = ""): Promise<ReleaseManifest> {
  const url = overrideUrl || (await manifestUrl(env));
  // The manifest URL is owner-supplied on /update/check-url, so it must not be
  // usable as an SSRF primitive against internal services.
  const { response, bytes } = await fetchOutbound(url, {
    headers: {
      accept: "application/json",
      "user-agent": `CFPress/${env.CFPRESS_VERSION ?? "0.1.0"}`,
      "cache-control": "no-cache",
    },
    maxBytes: 1024 * 1024,
    timeoutMs: 15_000,
  });
  if (!response.ok) {
    throw new AppError(502, "release_unreachable", `The release server returned ${response.status}`);
  }
  let payload: unknown = null;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes ?? new Uint8Array()));
  } catch {
    payload = null;
  }
  const parsed = releaseManifestSchema.safeParse(payload);
  if (!parsed.success) {
    throw new AppError(502, "release_invalid", "The release manifest is invalid", parsed.error.issues);
  }
  return parsed.data;
}

export async function checkForUpdate(env: Env, overrideUrl = ""): Promise<ReleaseCheck> {
  const currentVersion = env.CFPRESS_VERSION ?? "0.1.0";
  const manifest = await fetchReleaseManifest(env, overrideUrl);
  const type = updateType(currentVersion, manifest.version);
  return {
    currentVersion,
    manifest,
    updateAvailable: type !== "none",
    updateType: type,
  };
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

interface CloudflareConfig {
  accountId: string;
  apiToken: string;
  workerName: string;
}

async function cloudflareConfig(env: Env): Promise<CloudflareConfig> {
  const config = await getUpdateConfig(env);
  const accountId = config.cloudflareAccountId;
  const workerName = config.workerName || env.CF_VERSION_METADATA?.tag || "cfpress";
  if (!accountId || !config.cloudflareApiToken) {
    throw new AppError(
      400,
      "cloudflare_not_configured",
      "Add a Cloudflare Account ID and API token in Settings → Updates before applying updates",
    );
  }
  let apiToken = config.cloudflareApiToken;
  try {
    apiToken = await decryptSecret(env, apiToken);
  } catch {
    apiToken = config.cloudflareApiToken;
  }
  return { accountId, apiToken, workerName };
}

async function cfApi(
  config: CloudflareConfig,
  path: string,
  init: RequestInit = {},
): Promise<Record<string, unknown>> {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${config.apiToken}`,
      ...(init.body instanceof FormData ? {} : { "content-type": "application/json" }),
      ...(init.headers ?? {}),
    },
  });
  const payload = (await response.json().catch(() => ({}))) as {
    success?: boolean;
    errors?: Array<{ message?: string }>;
    result?: unknown;
  };
  if (!response.ok || payload.success === false) {
    const message = payload.errors?.[0]?.message ?? `Cloudflare returned ${response.status}`;
    throw new AppError(502, "cloudflare_api_error", message);
  }
  return (payload.result ?? {}) as Record<string, unknown>;
}

async function uploadAssets(
  env: Env,
  config: CloudflareConfig,
  zipBytes: Uint8Array,
): Promise<{ jwt: string; files: Array<{ path: string; hash: string }> }> {
  const entries = unzipSync(zipBytes);
  const files: Array<{ path: string; hash: string; bytes: Uint8Array }> = [];
  for (const [rawPath, bytes] of Object.entries(entries)) {
    if (!bytes.byteLength) continue;
    if (rawPath.endsWith("/")) continue;
    const path = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
    files.push({ path, hash: await sha256Hex(bytes), bytes });
  }
  const manifest: Record<string, { hash: string; size: number }> = {};
  for (const file of files) manifest[file.path] = { hash: file.hash, size: file.bytes.byteLength };

  const session = await cfApi(
    config,
    `/accounts/${config.accountId}/workers/scripts/${config.workerName}/assets-upload-session`,
    { method: "POST", body: JSON.stringify({ manifest }) },
  );
  const buckets = Array.isArray(session.buckets) ? (session.buckets as string[][]) : [];
  let jwt = typeof session.jwt === "string" ? session.jwt : "";
  const byHash = new Map(files.map((file) => [file.hash, file]));

  for (const bucket of buckets) {
    const form = new FormData();
    for (const hash of bucket) {
      const file = byHash.get(hash);
      if (!file) continue;
      form.append(hash, base64(file.bytes));
    }
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/workers/assets/upload?base64=true`,
      {
        method: "POST",
        headers: jwt ? { authorization: `Bearer ${jwt}` } : {},
        body: form,
      },
    );
    const payload = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      errors?: Array<{ message?: string }>;
      result?: { jwt?: string };
    };
    if (!response.ok || payload.success === false) {
      throw new AppError(
        502,
        "cloudflare_assets_error",
        payload.errors?.[0]?.message ?? `Cloudflare asset upload returned ${response.status}`,
      );
    }
    if (payload.result?.jwt) jwt = payload.result.jwt;
  }

  void env;
  return { jwt, files: files.map((file) => ({ path: file.path, hash: file.hash })) };
}

async function deployWorker(
  env: Env,
  config: CloudflareConfig,
  workerBytes: Uint8Array,
  assetsZip: Uint8Array | null,
): Promise<{ versionId: string; assets: number }> {
  let assets: { jwt: string; files: Array<{ path: string; hash: string }> } | null = null;
  if (assetsZip) assets = await uploadAssets(env, config, assetsZip);

  const metadata: Record<string, unknown> = {
    main_module: "worker.mjs",
    compatibility_date: "2026-12-02",
    keep_bindings: [
      "plain_text",
      "secret_text",
      "kv_namespace",
      "d1",
      "r2_bucket",
      "service",
      "ai",
      "analytics_engine",
      "queue",
      "durable_object_namespace",
      "webassembly_module",
      "text_blob",
      "json",
    ],
  };
  if (assets) {
    metadata.assets = {
      jwt: assets.jwt,
      config: { html_handling: "auto-trailing-slash", not_found_handling: "none" },
      files: assets.files,
    };
  }

  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }), "metadata");
  form.append("worker.mjs", new Blob([workerBytes], { type: "application/javascript+module" }), "worker.mjs");

  const result = await cfApi(
    config,
    `/accounts/${config.accountId}/workers/scripts/${config.workerName}`,
    { method: "PUT", body: form },
  );
  const versionId =
    (typeof result.version_id === "string" && result.version_id) ||
    (typeof result.id === "string" && result.id) ||
    "";
  return { versionId, assets: assets?.files.length ?? 0 };
}

function shouldIgnoreMigrationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /duplicate column|already exists/i.test(message);
}

export interface ApplyResult {
  fromVersion: string;
  toVersion: string;
  snapshotId: string;
  versionId: string;
  migrations: number;
  published: { pages: number; posts: number };
}

export async function applyUpdate(
  env: Env,
  manifestInput: ReleaseManifest,
  origin: string,
  options: { automatic?: boolean } = {},
): Promise<ApplyResult> {
  const manifest = releaseManifestSchema.parse(manifestInput);
  const currentVersion = env.CFPRESS_VERSION ?? "0.1.0";
  if (compareVersions(manifest.version, currentVersion) <= 0) {
    throw new AppError(409, "not_newer", `Version ${manifest.version} is not newer than ${currentVersion}`);
  }
  if (manifest.min_version && compareVersions(currentVersion, manifest.min_version) < 0) {
    throw new AppError(409, "update_requires_minimum", `This release requires CFPress ${manifest.min_version} or newer`);
  }

  const config = await cloudflareConfig(env);
  const updateId = randomId("upd");
  const snapshot = await createSnapshot(env, `pre-update ${currentVersion} -> ${manifest.version}`);
  let versionId = "";
  let migrations = 0;

  try {
    const workerDownload = await fetchOutbound(manifest.worker_url, {
      headers: { "cache-control": "no-cache" },
      maxBytes: 25 * 1024 * 1024,
      timeoutMs: 30_000,
    });
    if (!workerDownload.response.ok) {
      throw new AppError(
        502,
        "release_download_failed",
        `The worker bundle returned ${workerDownload.response.status}`,
      );
    }
    const workerBytes = workerDownload.bytes ?? new Uint8Array();
    const workerHash = await sha256Hex(workerBytes);
    if (workerHash.toLowerCase() !== manifest.sha256.worker.toLowerCase()) {
      throw new AppError(422, "checksum_mismatch", "The worker bundle checksum does not match the release manifest");
    }

    let assetsZip: Uint8Array | null = null;
    if (manifest.sha256.assets) {
      const assetsDownload = await fetchOutbound(manifest.assets_manifest_url, {
        headers: { "cache-control": "no-cache" },
        maxBytes: 50 * 1024 * 1024,
        timeoutMs: 60_000,
      });
      if (!assetsDownload.response.ok) {
        throw new AppError(
          502,
          "release_download_failed",
          `The assets bundle returned ${assetsDownload.response.status}`,
        );
      }
      const assetsBytes = assetsDownload.bytes ?? new Uint8Array();
      const assetsHash = await sha256Hex(assetsBytes);
      if (assetsHash.toLowerCase() !== manifest.sha256.assets.toLowerCase()) {
        throw new AppError(422, "checksum_mismatch", "The assets bundle checksum does not match the release manifest");
      }
      assetsZip = assetsBytes;
    }

    const deployed = await deployWorker(env, config, workerBytes, assetsZip);
    versionId = deployed.versionId;

    for (const statement of manifest.migrations) {
      const sql = statement.trim();
      if (!sql) continue;
      try {
        await env.DB.exec(sql);
        migrations += 1;
      } catch (error) {
        if (shouldIgnoreMigrationError(error)) continue;
        throw new AppError(500, "migration_failed", `A release migration failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const published = await publishEverything(env, origin);
    await setSetting(env, "installed_version", manifest.version);

    await run(
      env.DB,
      `INSERT INTO update_history (id, from_version, to_version, status, changelog, detail, created_at)
       VALUES (?, ?, ?, 'complete', ?, ?, ?)`,
      updateId,
      currentVersion,
      manifest.version,
      manifest.changelog.slice(0, 20_000),
      JSON.stringify({
        snapshotId: snapshot.id,
        versionId,
        migrations,
        assets: deployed.assets,
        automatic: options.automatic === true,
      }),
      now(),
    );

    await logActivity(env, {
      actorEmail: "system",
      action: options.automatic ? "update.auto" : "update.apply",
      entityType: "update",
      entityId: updateId,
      detail: { from: currentVersion, to: manifest.version, snapshotId: snapshot.id },
    });

    try {
      await sendEmail(env, {
        to: await getSetting<string>(env, "admin_email", ""),
        subject: `CFPress updated to ${manifest.version}`,
        html: `<p>CFPress was updated from ${currentVersion} to ${manifest.version}.</p><p>A pre-update snapshot was saved as <code>${snapshot.id}</code>.</p>`,
        kind: "update",
      });
    } catch {
      // Update notifications are best-effort.
    }

    return {
      fromVersion: currentVersion,
      toVersion: manifest.version,
      snapshotId: snapshot.id,
      versionId,
      migrations,
      published,
    };
  } catch (error) {
    await run(
      env.DB,
      `INSERT INTO update_history (id, from_version, to_version, status, changelog, detail, created_at)
       VALUES (?, ?, ?, 'failed', ?, ?, ?)`,
      updateId,
      currentVersion,
      manifest.version,
      manifest.changelog.slice(0, 20_000),
      JSON.stringify({
        snapshotId: snapshot.id,
        versionId,
        error: error instanceof Error ? error.message : String(error),
      }),
      now(),
    );
    throw error;
  }
}

export async function autoUpdateIfAllowed(env: Env, origin: string): Promise<ReleaseCheck | null> {
  const config = await getUpdateConfig(env);
  if (!config.autoMinor) return null;
  const check = await checkForUpdate(env);
  if (!check.updateAvailable) return check;
  if (check.updateType === "major") return check;
  await applyUpdate(env, check.manifest, origin, { automatic: true });
  return check;
}

export interface RollbackResult {
  updateId: string;
  restoredSnapshot: string;
  versionId: string;
  published: { pages: number; posts: number };
}

export async function rollbackUpdate(env: Env, updateId: string, origin: string): Promise<RollbackResult> {
  const row = await first<{
    id: string;
    from_version: string;
    to_version: string;
    detail: string;
  }>(env.DB, "SELECT * FROM update_history WHERE id = ?", updateId);
  if (!row) throw new AppError(404, "not_found", "Update history entry not found");
  let detail: Record<string, unknown> = {};
  try {
    detail = JSON.parse(row.detail) as Record<string, unknown>;
  } catch {
    detail = {};
  }
  const snapshotId = typeof detail.snapshotId === "string" ? detail.snapshotId : "";
  if (!snapshotId) throw new AppError(409, "no_snapshot", "This update has no pre-update snapshot to restore");

  const archive = await loadSnapshot(env, snapshotId);
  const restored = await restoreArchive(env, archive, { overwrite: true, origin });

  let versionId = "";
  const previousVersionId = typeof detail.versionId === "string" ? detail.versionId : "";
  if (previousVersionId) {
    try {
      const config = await cloudflareConfig(env);
      await cfApi(config, `/accounts/${config.accountId}/workers/scripts/${config.workerName}/deployments`, {
        method: "POST",
        body: JSON.stringify({ versions: [{ version_id: previousVersionId, percentage: 100 }] }),
      });
      versionId = previousVersionId;
    } catch {
      // Content is already restored; a Worker version rollback is best-effort.
    }
  }

  await run(
    env.DB,
    "UPDATE update_history SET status = 'rolled_back', detail = ? WHERE id = ?",
    JSON.stringify({ ...detail, rolledBackAt: new Date().toISOString(), restoredVersionId: versionId }),
    updateId,
  );
  await setSetting(env, "installed_version", row.from_version);
  await logActivity(env, {
    actorEmail: "system",
    action: "update.rollback",
    entityType: "update",
    entityId: updateId,
    detail: { restoredSnapshot: snapshotId },
  });
  return { updateId, restoredSnapshot: snapshotId, versionId, published: restored.published };
}

export async function updateHistory(env: Env): Promise<Array<Record<string, unknown>>> {
  const rows = await all<{
    id: string;
    from_version: string;
    to_version: string;
    status: string;
    changelog: string;
    detail: string;
    created_at: number;
  }>(env.DB, "SELECT * FROM update_history ORDER BY created_at DESC LIMIT 20");
  return rows.map((row) => {
    let detail: Record<string, unknown> = {};
    try {
      detail = JSON.parse(row.detail) as Record<string, unknown>;
    } catch {
      detail = {};
    }
    return {
      id: row.id,
      fromVersion: row.from_version,
      toVersion: row.to_version,
      status: row.status,
      changelog: row.changelog,
      detail,
      createdAt: new Date(row.created_at).toISOString(),
    };
  });
}

export async function currentVersion(env: Env): Promise<string> {
  return (await getSetting<string>(env, "installed_version", "")) || env.CFPRESS_VERSION || "0.1.0";
}

export async function originFor(env: Env): Promise<string> {
  const url = await siteUrl(env);
  if (url) return url.replace(/\/$/, "");
  const host = await getSetting<string>(env, "canonical_host", "");
  return host ? `https://${host}` : "";
}
