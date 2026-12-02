#!/usr/bin/env node
/**
 * build-release.ts — Generates the complete CFPress release bundle.
 *
 * Outputs:
 *   dist/worker.mjs            — bundled Worker
 *   dist/assets.json           — manifest for the self-updater (path/content-type/size/sha256)
 *   dist/release.json          — release manifest (matches runtime releaseManifestSchema)
 *   dist/SHA256SUMS.txt        — checksums for GitHub Release verification
 *
 * Pipeline:
 *   1. vite build             → dist/admin/*
 *   2. wrangler deploy --dry-run --outdir dist/worker → dist/worker/index.js
 *   3. Rename index.js → worker.mjs
 *   4. Generate assets.json from dist/admin/*
 *   5. Generate release.json + SHA256SUMS.txt
 */

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync, renameSync, mkdirSync, existsSync } from "node:fs";
import { join, relative, posix } from "node:path";
import { execSync } from "node:child_process";

const ROOT = process.cwd();
const DIST = join(ROOT, "dist");
const ADMIN_DIST = join(DIST, "admin");
const WORKER_OUT = join(DIST, "worker");
const WORKER_BUNDLE = join(WORKER_OUT, "index.js");
const WORKER_MJS = join(DIST, "worker.mjs");

// ── 1. vite build (admin SPA) ────────────────────────────────────────────────
console.log("[1/5] Building admin SPA (vite)...");
execSync("pnpm vite build", { cwd: ROOT, stdio: "inherit" });

// ── 2. wrangler dry-run bundle ───────────────────────────────────────────────
console.log("[2/5] Bundling Worker (wrangler deploy --dry-run --outdir)...");
if (existsSync(WORKER_OUT)) {
  execSync(`rm -rf ${JSON.stringify(WORKER_OUT)}`, { cwd: ROOT, stdio: "inherit" });
}
mkdirSync(WORKER_OUT, { recursive: true });
execSync(`wrangler deploy --dry-run --outdir ${JSON.stringify(relative(ROOT, WORKER_OUT))}`, {
  cwd: ROOT,
  stdio: "inherit",
  env: { ...process.env, CLOUDFLARE_API_TOKEN: "dry-run", CLOUDFLARE_ACCOUNT_ID: "dry-run" },
});

// ── 3. Rename index.js → worker.mjs ─────────────────────────────────────────
console.log("[3/5] Renaming Worker bundle → worker.mjs...");
if (!existsSync(WORKER_BUNDLE)) {
  throw new Error(`Expected ${WORKER_BUNDLE} to exist after wrangler dry-run.`);
}
renameSync(WORKER_BUNDLE, WORKER_MJS);

// ── 4. Generate assets.json ─────────────────────────────────────────────────
console.log("[4/5] Generating assets.json...");
const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".map": "application/json",
};

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function walk(dir: string, prefix: string): Array<{ path: string; contentType: string; size: number; sha256: string }> {
  const result: Array<{ path: string; contentType: string; size: number; sha256: string }> = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const rel = posix.join(prefix, entry);
    if (statSync(full).isDirectory()) {
      result.push(...walk(full, rel));
    } else {
      const ext = entry.slice(entry.lastIndexOf("."));
      result.push({
        path: "/" + rel,
        contentType: CONTENT_TYPES[ext] ?? "application/octet-stream",
        size: statSync(full).size,
        sha256: sha256File(full),
      });
    }
  }
  return result;
}

const assets = walk(ADMIN_DIST, "");
writeFileSync(join(DIST, "assets.json"), JSON.stringify({ files: assets }, null, 2) + "\n");

// ── 5. Generate release.json + SHA256SUMS.txt ───────────────────────────────
console.log("[5/5] Generating release.json + SHA256SUMS.txt...");
const VERSION = process.env.npm_package_version ?? "0.1.0";
const WORKER_SHA = sha256File(WORKER_MJS);
const ASSETS_SHA = sha256File(join(DIST, "assets.json"));

const releaseManifest = {
  version: VERSION,
  changelog: process.env.CFPRESS_CHANGELOG ?? "See GitHub releases for details.",
  worker_url: `https://github.com/codenexium/cfpress/releases/download/v${VERSION}/worker.mjs`,
  assets_manifest_url: `https://github.com/codenexium/cfpress/releases/download/v${VERSION}/assets.json`,
  migrations: readdirSync(join(ROOT, "migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => `migrations/${f}`),
  sha256: {
    worker: WORKER_SHA,
    assets: ASSETS_SHA,
  },
  min_version: process.env.CFPRESS_MIN_VERSION ?? "",
  published_at: new Date().toISOString(),
};

writeFileSync(join(DIST, "release.json"), JSON.stringify(releaseManifest, null, 2) + "\n");

// SHA256SUMS.txt — format compatible with `sha256sum -c` (paths relative to repo root)
const sums = [
  `${WORKER_SHA}  dist/worker.mjs`,
  `${ASSETS_SHA}  dist/assets.json`,
  `${sha256File(join(DIST, "release.json"))}  dist/release.json`,
];
for (const entry of assets) {
  // entry.path is like "/assets/foo.js" → strip leading "/" → "assets/foo.js"
  const relPath = entry.path.startsWith("/") ? entry.path.slice(1) : entry.path;
  sums.push(`${entry.sha256}  dist/admin/${relPath}`);
}
writeFileSync(join(DIST, "SHA256SUMS.txt"), sums.join("\n") + "\n");

console.log(`\n✅ Release bundle complete:`);
console.log(`   dist/worker.mjs      (${WORKER_SHA.slice(0, 16)}…)`);
console.log(`   dist/assets.json     (${ASSETS_SHA.slice(0, 16)}…)`);
console.log(`   dist/release.json    (v${VERSION})`);
console.log(`   dist/SHA256SUMS.txt  (${sums.length} entries)`);
console.log(`   dist/admin/          (${assets.length} files)`);