import type { Env } from "../env";
import type { AiConfig, AiBuildOptionsInput } from "../../shared/schemas";
import { AI_BUILD_LIMITS, MAX_MEDIA_BYTES, RESERVED_PATHS, RESERVED_SLUGS } from "../../shared/constants";
import { BUSINESS_FIELDS } from "../../shared/tag-catalog";
import { all, first, getSetting, now, run, setSetting } from "../db/client";
import { AppError } from "../lib/response";
import { randomId } from "../lib/crypto";
import {
  getAiConfig,
  getAppearance,
  getBusinessProfile,
  getImageProviderConfig,
  siteName,
  siteTagline,
} from "./settings";
import {
  deriveBuildSteps,
  generateComponent,
  generatePage,
  generatePost,
  generatePlugin,
  imagePrompt,
  type BuildPlan,
  type PlannedStep,
  type TagRegistry,
} from "./ai-builder";
import { generateImageDataUrl, slugify, type ComponentDraft } from "./ai";
import {
  createBlogDraft,
  createComponentDraft,
  createGallery,
  createPageDraft,
  ensureCategory,
  ensureTag,
} from "./content";
import { storeGeneratedImage, storeImportedImage } from "./media-store";
import { installPlugin } from "./plugins";
import { publishBlogPost, publishPage, rebuildFeeds } from "./publish";

/* ------------------------------- row types ------------------------------- */

export type BuildSessionStatus =
  | "planning"
  | "ready"
  | "building"
  | "complete"
  | "failed"
  | "cancelled"
  | "rolled_back";

export type BuildStepStatus = "pending" | "running" | "complete" | "failed" | "skipped" | "cancelled";

export interface BuildSessionRow {
  id: string;
  title: string;
  instruction: string;
  status: BuildSessionStatus;
  provider: string;
  model: string;
  options_json: string;
  plan_json: string;
  summary: string;
  created_by: string | null;
  created_at: number;
  updated_at: number;
}

export interface BuildStepRow {
  id: string;
  session_id: string;
  sequence: number;
  kind: string;
  label: string;
  status: BuildStepStatus;
  input_json: string;
  output_json: string;
  artifact_type: string;
  artifact_id: string;
  error: string;
  tokens_in: number;
  tokens_out: number;
  started_at: number | null;
  finished_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface BuildMessageRow {
  id: string;
  session_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  created_at: number;
}

export interface StepOutput {
  message?: string;
  notes?: string[];
  skipped?: boolean;
  artifactType?: string;
  artifactId?: string;
  slug?: string;
  plannedSlug?: string;
  title?: string;
  path?: string;
  url?: string;
  type?: string;
  shortcodes?: string[];
  fieldsApplied?: string[];
  counts?: Record<string, number>;
}

export interface StepOutcome {
  step: BuildStepRow;
  steps: BuildStepRow[];
  session: BuildSessionRow;
  nextStepId: string | null;
  done: boolean;
  error?: string;
}

/* ------------------------------- utilities ------------------------------ */

function parseRecord(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function parsePlan(session: BuildSessionRow): BuildPlan {
  return parseRecord(session.plan_json) as unknown as BuildPlan;
}

export function parseOptions(session: BuildSessionRow): AiBuildOptionsInput {
  return parseRecord(session.options_json) as unknown as AiBuildOptionsInput;
}

export function parseStepOutput(step: BuildStepRow): StepOutput {
  return parseRecord(step.output_json) as unknown as StepOutput;
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function normalizePath(value: string, fallback: string): string {
  let path = value.trim() || fallback;
  if (!path.startsWith("/")) path = `/${path}`;
  path = `/${path.split("/").filter(Boolean).join("/")}`;
  return path || "/";
}

function claimSlug(raw: string, fallback: string, used: Set<string>, notes: string[], label: string): string {
  const base = slugify(raw) || slugify(fallback) || "item";
  let candidate = base;
  let counter = 1;
  while (used.has(candidate) || RESERVED_SLUGS.has(candidate)) {
    counter += 1;
    candidate = `${base}-${counter}`;
  }
  used.add(candidate);
  if (candidate !== raw) notes.push(`${label} slug "${raw || base}" changed to "${candidate}" to avoid a conflict.`);
  return candidate;
}

function claimPath(raw: string, fallback: string, used: Set<string>, notes: string[], label: string): string {
  const base = normalizePath(raw, fallback);
  let candidate = base;
  let counter = 1;
  while (used.has(candidate) || RESERVED_PATHS.has(candidate)) {
    counter += 1;
    candidate = base === "/" ? `/home-${counter}` : `${base}-${counter}`;
  }
  used.add(candidate);
  if (candidate !== base) notes.push(`${label} path "${base}" changed to "${candidate}" to avoid a conflict.`);
  return candidate;
}

const IMAGE_PROVIDER_HOSTS: Record<string, (query: string, apiKey: string) => string> = {
  unsplash: (query, _apiKey) =>
    `https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}&per_page=1&orientation=landscape`,
  pexels: (query, _apiKey) =>
    `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&per_page=1`,
  pixabay: (query, apiKey) =>
    `https://pixabay.com/api/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&per_page=1&image_type=photo`,
};

function providerAuthHeader(provider: string, apiKey: string): Record<string, string> {
  if (provider === "unsplash") return { Authorization: `Client-ID ${apiKey}` };
  if (provider === "pexels") return { Authorization: apiKey };
  return {};
}

function extractProviderImage(provider: string, data: unknown): { url: string; alt: string } | null {
  try {
    if (provider === "unsplash") {
      const photo = (data as { results?: unknown[] }).results?.[0] as Record<string, unknown> | undefined;
      const urls = photo?.urls as Record<string, unknown> | undefined;
      if (photo && typeof urls?.regular === "string") {
        return { url: urls.regular as string, alt: typeof photo.alt_description === "string" ? (photo.alt_description as string) : "" };
      }
    } else if (provider === "pexels") {
      const photo = (data as { photos?: unknown[] }).photos?.[0] as Record<string, unknown> | undefined;
      const src = photo?.src as Record<string, unknown> | undefined;
      const url =
        typeof src?.large === "string"
          ? (src.large as string)
          : typeof src?.medium === "string"
            ? (src.medium as string)
            : "";
      if (photo && url) return { url, alt: typeof photo.alt === "string" ? (photo.alt as string) : "" };
    } else if (provider === "pixabay") {
      const hit = (data as { hits?: unknown[] }).hits?.[0] as Record<string, unknown> | undefined;
      const url =
        typeof hit?.webformatURL === "string"
          ? (hit.webformatURL as string)
          : typeof hit?.largeImageURL === "string"
            ? (hit.largeImageURL as string)
            : "";
      if (hit && url) return { url, alt: typeof hit.tags === "string" ? (hit.tags as string) : "" };
    }
  } catch {
    return null;
  }
  return null;
}

async function importImageFromProvider(
  env: Env,
  query: string,
  actorId: string | null,
): Promise<{ id: string; slug: string; url: string; alt: string } | null> {
  const config = await getImageProviderConfig(env);
  const providers: Array<[string, { enabled: boolean; apiKey: string }]> = Object.entries(config).map(
    ([key, value]) => [key, value as { enabled: boolean; apiKey: string }],
  );
  for (const [provider, { enabled, apiKey }] of providers) {
    if (!enabled || !apiKey) continue;
    try {
      const url = IMAGE_PROVIDER_HOSTS[provider]?.(query, apiKey);
      if (!url) continue;
      const response = await fetch(url, { headers: providerAuthHeader(provider, apiKey) });
      if (!response.ok) continue;
      const data = (await response.json()) as unknown;
      const image = extractProviderImage(provider, data);
      if (!image) continue;
      const { bytes, mime } = await (async () => {
        const imageResponse = await fetch(image.url, { redirect: "follow" });
        if (!imageResponse.ok) throw new Error(`HTTP ${imageResponse.status}`);
        const arrayBuffer = await imageResponse.arrayBuffer();
        const contentType = imageResponse.headers.get("content-type") ?? "image/jpeg";
        return { bytes: new Uint8Array(arrayBuffer), mime: contentType };
      })();
      if (bytes.byteLength > MAX_MEDIA_BYTES) continue;
      const slug = slugify(`${provider}-${image.alt || query}`) || `image-${Date.now()}`;
      const stored = await storeImportedImage(env, {
        slug,
        bytes,
        mime,
        altText: image.alt.slice(0, 500) || query,
        aiDescription: `Imported from ${provider} · ${image.alt || query}`,
        filename: `${slug}.${mime.split("/")[1] ?? "jpg"}`,
        uploadedBy: actorId ?? null,
      });
      return { id: stored.id, slug: stored.slug, url: stored.url, alt: image.alt || query };
    } catch {
      continue;
    }
  }
  return null;
}

/* ---------------------------- plan preparation --------------------------- */

/**
 * Re-home every planned artifact onto a free slug/path before any step runs.
 * Nothing is ever overwritten; conflicts are auto-suffixed and reported.
 */
export async function preparePlanForExecution(
  env: Env,
  plan: BuildPlan,
): Promise<BuildPlan> {
  const [pages, posts, components, galleries, media, plugins] = await Promise.all([
    all<{ slug: string; path: string }>(env.DB, "SELECT slug, path FROM pages"),
    all<{ slug: string; path: string }>(env.DB, "SELECT slug, path FROM blog_posts"),
    all<{ slug: string }>(env.DB, "SELECT slug FROM components"),
    all<{ slug: string }>(env.DB, "SELECT slug FROM galleries"),
    all<{ slug: string }>(env.DB, "SELECT slug FROM media"),
    all<{ slug: string }>(env.DB, "SELECT slug FROM plugins"),
  ]);

  const notes: string[] = [];
  const pageAndPostSlugs = new Set([...pages.map((row) => row.slug), ...posts.map((row) => row.slug)]);
  const paths = new Set([...pages.map((row) => row.path), ...posts.map((row) => row.path)]);
  const componentSlugs = new Set(components.map((row) => row.slug));
  const gallerySlugs = new Set(galleries.map((row) => row.slug));
  const mediaSlugs = new Set(media.map((row) => row.slug));
  const pluginSlugs = new Set(plugins.map((row) => row.slug));

  const mediaMap = new Map<string, string>();
  const preparedMedia = plan.media.slice(0, AI_BUILD_LIMITS.maxMedia).map((item) => {
    const nextSlug = claimSlug(item.slug, item.alt || "image", mediaSlugs, notes, "Image");
    mediaMap.set(item.slug, nextSlug);
    return { ...item, slug: nextSlug };
  });

  const preparedGalleries = plan.galleries.slice(0, AI_BUILD_LIMITS.maxGalleries).map((item) => ({
    ...item,
    slug: claimSlug(item.slug, item.name, gallerySlugs, notes, "Gallery"),
    mediaSlugs: item.mediaSlugs.map((slug) => mediaMap.get(slug) ?? slug),
  }));

  const preparedComponents = plan.components.slice(0, AI_BUILD_LIMITS.maxComponents).map((item) => ({
    ...item,
    slug: claimSlug(item.slug, item.name, componentSlugs, notes, "Component"),
  }));

  const preparedPosts = plan.posts.slice(0, AI_BUILD_LIMITS.maxPosts).map((item) => ({
    ...item,
    slug: claimSlug(item.slug, item.title, pageAndPostSlugs, notes, "Article"),
    path: claimPath(item.path, `/blog/${item.slug}`, paths, notes, "Article"),
    coverMediaSlug: item.coverMediaSlug ? mediaMap.get(item.coverMediaSlug) ?? "" : "",
  }));

  const preparedPages = plan.pages.slice(0, AI_BUILD_LIMITS.maxPages).map((item) => ({
    ...item,
    slug: claimSlug(item.slug, item.title, pageAndPostSlugs, notes, "Page"),
    path: claimPath(item.path, `/${item.slug}`, paths, notes, "Page"),
  }));

  const preparedPlugins = plan.plugins.slice(0, AI_BUILD_LIMITS.maxPlugins).map((item) => ({
    ...item,
    slug: claimSlug(item.slug, item.name, pluginSlugs, notes, "Plugin"),
  }));

  return {
    ...plan,
    media: preparedMedia,
    galleries: preparedGalleries,
    components: preparedComponents,
    posts: preparedPosts,
    pages: preparedPages,
    plugins: preparedPlugins,
    notes: [...new Set([...(plan.notes ?? []), ...notes])],
  };
}

/* ------------------------------ data access ----------------------------- */

export async function getBuildSession(env: Env, id: string): Promise<BuildSessionRow | null> {
  return first<BuildSessionRow>(env.DB, "SELECT * FROM ai_build_sessions WHERE id = ?", id);
}

export async function listBuildSteps(env: Env, sessionId: string): Promise<BuildStepRow[]> {
  return all<BuildStepRow>(env.DB, "SELECT * FROM ai_build_steps WHERE session_id = ? ORDER BY sequence ASC", sessionId);
}

export async function listBuildMessages(env: Env, sessionId: string): Promise<BuildMessageRow[]> {
  return all<BuildMessageRow>(env.DB, "SELECT * FROM ai_messages WHERE session_id = ? ORDER BY created_at ASC", sessionId);
}

export async function listBuildSessions(env: Env, limit = 30): Promise<BuildSessionRow[]> {
  return all<BuildSessionRow>(
    env.DB,
    "SELECT * FROM ai_build_sessions ORDER BY created_at DESC LIMIT ?",
    Math.max(1, Math.min(100, limit)),
  );
}

/** Persist a freshly planned session and its ordered steps. */
export async function createBuildSession(
  env: Env,
  input: {
    instruction: string;
    options: AiBuildOptionsInput;
    plan: BuildPlan;
    provider: string;
    model: string;
    actorId: string | null;
  },
): Promise<BuildSessionRow> {
  const id = randomId("aib");
  const timestamp = now();
  const title = (input.plan.site.name || input.instruction.split(/[\n.]/)[0] || "New site").trim().slice(0, 160);
  const steps = deriveBuildSteps(input.plan, input.options);

  await run(
    env.DB,
    `INSERT INTO ai_build_sessions
      (id, title, instruction, status, provider, model, options_json, plan_json, summary, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    title,
    input.instruction,
    input.provider,
    input.model,
    JSON.stringify(input.options),
    JSON.stringify(input.plan),
    input.plan.summary.slice(0, 2000),
    input.actorId,
    timestamp,
    timestamp,
  );

  let sequence = 0;
  for (const step of steps) {
    sequence += 1;
    await run(
      env.DB,
      `INSERT INTO ai_build_steps
        (id, session_id, sequence, kind, label, status, input_json, output_json, artifact_type, artifact_id,
         error, tokens_in, tokens_out, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, '{}', '', '', '', 0, 0, ?, ?)`,
      randomId("ais"),
      id,
      sequence,
      step.kind,
      step.label,
      JSON.stringify(step.input),
      timestamp,
      timestamp,
    );
  }

  await addBuildMessage(env, id, "user", input.instruction);
  await addBuildMessage(
    env,
    id,
    "assistant",
    `${input.plan.summary}\n\nPlan: ${input.plan.pages.length} pages, ${input.plan.components.length} components, ${input.plan.media.length} images, ${input.plan.galleries.length} galleries, ${input.plan.posts.length} articles, ${input.plan.plugins.length} plugins.`,
  );
  const session = await getBuildSession(env, id);
  if (!session) throw new AppError(500, "build_create_failed", "The build session could not be saved");
  return session;
}

export async function addBuildMessage(
  env: Env,
  sessionId: string,
  role: BuildMessageRow["role"],
  content: string,
): Promise<void> {
  await run(
    env.DB,
    "INSERT INTO ai_messages (id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)",
    randomId("aim"),
    sessionId,
    role,
    content.slice(0, 8000),
    now(),
  );
}

async function updateSessionStatus(env: Env, sessionId: string, status: BuildSessionStatus): Promise<void> {
  await run(
    env.DB,
    "UPDATE ai_build_sessions SET status = ?, updated_at = ? WHERE id = ?",
    status,
    now(),
    sessionId,
  );
}

async function touchStep(
  env: Env,
  stepId: string,
  input: {
    status: BuildStepStatus;
    output?: StepOutput;
    artifactType?: string;
    artifactId?: string;
    error?: string;
    tokensIn?: number;
    tokensOut?: number;
    startedAt?: number | null;
    finishedAt?: number | null;
  },
): Promise<void> {
  await run(
    env.DB,
    `UPDATE ai_build_steps
       SET status = ?, output_json = ?, artifact_type = ?, artifact_id = ?, error = ?,
           tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, started_at = ?, finished_at = ?, updated_at = ?
     WHERE id = ?`,
    input.status,
    JSON.stringify(input.output ?? {}),
    input.artifactType ?? "",
    input.artifactId ?? "",
    input.error ?? "",
    input.tokensIn ?? 0,
    input.tokensOut ?? 0,
    input.startedAt ?? null,
    input.finishedAt ?? null,
    now(),
    stepId,
  );
}

function stepIsTerminal(status: BuildStepStatus): boolean {
  return status === "complete" || status === "skipped" || status === "cancelled";
}

function nextPending(steps: BuildStepRow[]): BuildStepRow | null {
  return steps.find((step) => step.status === "pending") ?? null;
}

async function finalizeSession(env: Env, sessionId: string, steps: BuildStepRow[]): Promise<BuildSessionRow> {
  const session = await getBuildSession(env, sessionId);
  if (!session) throw new AppError(404, "build_not_found", "Build session not found");
  if (session.status === "cancelled" || session.status === "rolled_back") return session;
  if (steps.some((step) => step.status === "running")) return session;
  if (steps.some((step) => step.status === "failed")) {
    if (session.status !== "failed") await updateSessionStatus(env, sessionId, "failed");
  } else if (steps.every((step) => stepIsTerminal(step.status))) {
    if (session.status !== "complete") await updateSessionStatus(env, sessionId, "complete");
  }
  return (await getBuildSession(env, sessionId)) ?? session;
}

/* ------------------------------- registry ------------------------------- */

async function activePluginShortcodes(env: Env): Promise<string[]> {
  const rows = await all<{ slug: string; manifest_json: string }>(
    env.DB,
    "SELECT slug, manifest_json FROM plugins WHERE status = 'active'",
  );
  const keys: string[] = [];
  for (const row of rows) {
    let names: string[] = [];
    try {
      const manifest = JSON.parse(row.manifest_json) as {
        shortcodes?: Array<{ name?: string }>;
      };
      names = (manifest.shortcodes ?? [])
        .map((shortcode) => text(shortcode.name))
        .filter(Boolean)
        .map((name) => `${row.slug}/${name}`);
    } catch {
      // Malformed manifests are ignored by the renderer too.
    }
    if (names.length) keys.push(...names);
    else keys.push(row.slug);
  }
  return [...new Set(keys)];
}

export async function buildTagRegistry(
  env: Env,
  steps: BuildStepRow[],
): Promise<TagRegistry> {
  const [components, media, galleries, posts, pluginShortcodes] = await Promise.all([
    all<{ slug: string }>(env.DB, "SELECT slug FROM components"),
    all<{ slug: string }>(env.DB, "SELECT slug FROM media"),
    all<{ slug: string }>(env.DB, "SELECT slug FROM galleries"),
    all<{ slug: string }>(env.DB, "SELECT slug FROM blog_posts WHERE status = 'published'"),
    activePluginShortcodes(env),
  ]);

  const registry: TagRegistry = {
    components: components.map((row) => row.slug),
    media: media.map((row) => row.slug),
    galleries: galleries.map((row) => row.slug),
    posts: posts.map((row) => row.slug),
    pluginShortcodes,
    businessFields: [...BUSINESS_FIELDS, "socials", "products"],
  };

  for (const step of steps) {
    if (step.status !== "complete" || !step.artifact_type) continue;
    const output = parseStepOutput(step);
    const slug = output.slug || "";
    if (!slug) continue;
    switch (step.artifact_type) {
      case "component":
        registry.components.push(slug);
        break;
      case "media":
        registry.media.push(slug);
        break;
      case "gallery":
        registry.galleries.push(slug);
        break;
      case "post":
        registry.posts.push(slug);
        break;
      case "plugin":
        if (output.shortcodes?.length) registry.pluginShortcodes.push(...output.shortcodes);
        else registry.pluginShortcodes.push(slug);
        break;
    }
  }

  // Keep any planned artifact names that were created under the exact slug.
  registry.components = [...new Set(registry.components)];
  registry.media = [...new Set(registry.media)];
  registry.galleries = [...new Set(registry.galleries)];
  registry.posts = [...new Set(registry.posts)];
  registry.pluginShortcodes = [...new Set(registry.pluginShortcodes)];
  return registry;
}

/* ------------------------------- executor ------------------------------- */

function findArtifact(steps: BuildStepRow[], artifactType: string, slug: string): StepOutput | null {
  for (const step of steps) {
    if (step.status !== "complete" || step.artifact_type !== artifactType) continue;
    const output = parseStepOutput(step);
    if (output.slug === slug) return output;
  }
  return null;
}

function applyBusinessProfile(
  existing: Record<string, unknown>,
  proposed: Record<string, unknown>,
): { profile: Record<string, unknown>; applied: string[] } {
  const profile = { ...existing };
  const applied: string[] = [];
  for (const field of BUSINESS_FIELDS) {
    const next = text(proposed[field]).trim();
    if (!next) continue;
    const current = text(profile[field]).trim();
    if (current) continue;
    profile[field] = next;
    applied.push(field);
  }
  return { profile, applied };
}

function tokenCategory(key: string): "color" | "font" | "layout" | "custom" {
  if (key.startsWith("font-") || key.includes("font")) return "font";
  if (key === "radius" || key === "container" || key.includes("width")) return "layout";
  if (/^#|color|slate|muted|surface|background|border|success|danger|primary|accent/.test(key)) return "color";
  return "custom";
}

async function applyDesign(
  env: Env,
  design: Record<string, unknown>,
  site: Record<string, unknown>,
): Promise<{ tokens: number; siteFields: string[] }> {
  let tokens = 0;
  for (const [key, value] of Object.entries(design)) {
    const tokenKey = slugify(key);
    const tokenValue = text(value).trim();
    if (!tokenKey || !tokenValue || !/^[a-z0-9-]+$/.test(tokenKey)) continue;
    await run(
      env.DB,
      `INSERT INTO design_tokens (id, token_key, value, category, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(token_key) DO UPDATE SET value = excluded.value, category = excluded.category, updated_at = excluded.updated_at`,
      randomId("tok"),
      tokenKey,
      tokenValue,
      tokenCategory(tokenKey),
      now(),
    );
    tokens += 1;
  }

  const siteFields: string[] = [];
  const proposedName = text(site.name).trim();
  const proposedTagline = text(site.tagline).trim();
  const proposedDescription = text(site.description).trim();
  const currentName = (await siteName(env)).trim();
  if (proposedName && (!currentName || currentName === "CFPress")) {
    await setSetting(env, "site_name", proposedName);
    siteFields.push("site_name");
  }
  if (proposedTagline && !(await siteTagline(env)).trim()) {
    await setSetting(env, "site_tagline", proposedTagline);
    siteFields.push("site_tagline");
  }
  if (proposedDescription && !String(await getSetting<string>(env, "site_description", "")).trim()) {
    await setSetting(env, "site_description", proposedDescription);
    siteFields.push("site_description");
  }
  return { tokens, siteFields };
}

async function applyAppearance(env: Env, steps: BuildStepRow[]): Promise<{ notes: string[] }> {
  const appearance = await getAppearance(env);
  const components = await all<{ slug: string; type: string }>(env.DB, "SELECT slug, type FROM components");
  const known = new Set(components.map((row) => row.slug));
  const notes: string[] = [];

  const header = steps
    .filter((step) => step.status === "complete" && step.artifact_type === "component")
    .map((step) => parseStepOutput(step))
    .find((output) => output.type === "header" && output.slug);
  const footer = steps
    .filter((step) => step.status === "complete" && step.artifact_type === "component")
    .map((step) => parseStepOutput(step))
    .find((output) => output.type === "footer" && output.slug);

  let changed = false;
  if (header?.slug && (!appearance.defaultHeaderComponent || !known.has(appearance.defaultHeaderComponent))) {
    appearance.defaultHeaderComponent = header.slug;
    changed = true;
  } else if (appearance.defaultHeaderComponent) {
    notes.push(`Kept the existing header component (${appearance.defaultHeaderComponent}).`);
  }
  if (footer?.slug && (!appearance.defaultFooterComponent || !known.has(appearance.defaultFooterComponent))) {
    appearance.defaultFooterComponent = footer.slug;
    changed = true;
  } else if (appearance.defaultFooterComponent) {
    notes.push(`Kept the existing footer component (${appearance.defaultFooterComponent}).`);
  }

  if (changed) {
    await setSetting(env, "appearance", appearance);
    await setSetting(env, "default_header_component", appearance.defaultHeaderComponent);
    await setSetting(env, "default_footer_component", appearance.defaultFooterComponent);
  }
  return { notes };
}

async function generatingConfig(env: Env): Promise<AiConfig> {
  return getAiConfig(env);
}

async function executeStep(
  env: Env,
  session: BuildSessionRow,
  step: BuildStepRow,
  steps: BuildStepRow[],
  origin: string,
): Promise<{ output: StepOutput; tokensIn: number; tokensOut: number }> {
  const plan = parsePlan(session);
  const input = parseRecord(step.input_json);
  const registry = await buildTagRegistry(env, steps);
  const context = { plan, registry };
  const actorId = session.created_by;

  switch (step.kind as PlannedStep["kind"]) {
    case "business": {
      const existing = (await getBusinessProfile(env)) as unknown as Record<string, unknown>;
      const { profile, applied } = applyBusinessProfile(existing, recordValue(input.business));
      if (applied.length) await setSetting(env, "business_profile", profile);
      return {
        output: {
          message: applied.length
            ? `Filled ${applied.length} empty business field${applied.length === 1 ? "" : "s"}: ${applied.join(", ")}.`
            : "Every business field already had a value, so nothing was overwritten.",
          fieldsApplied: applied,
        },
        tokensIn: 0,
        tokensOut: 0,
      };
    }

    case "design": {
      const { tokens, siteFields } = await applyDesign(env, recordValue(input.design), recordValue(input.site));
      const parts = [`Applied ${tokens} design token${tokens === 1 ? "" : "s"}.`];
      if (siteFields.length) parts.push(`Updated ${siteFields.join(", ")}.`);
      return { output: { message: parts.join(" ") }, tokensIn: 0, tokensOut: 0 };
    }

    case "category": {
      await ensureCategory(env, text(input.name), text(input.slug));
      return {
        output: { message: `Ensured category "${text(input.name)}".` },
        tokensIn: 0,
        tokensOut: 0,
      };
    }

    case "component": {
      const config = await generatingConfig(env);
      const generation = await generateComponent(env, config, input, context);
      const draft = generation.value;
      const requestedType = text(input.type, draft.type);
      const type: ComponentDraft["type"] = (
        ["header", "footer", "sidebar", "section", "carousel", "breadcrumb", "cta", "custom"] as const
      ).includes(requestedType as ComponentDraft["type"])
        ? (requestedType as ComponentDraft["type"])
        : "section";
      const created = await createComponentDraft(
        env,
        {
          ...draft,
          slug: text(input.slug, draft.slug),
          name: text(input.name, draft.name),
          type,
        },
        actorId,
      );
      return {
        output: {
          message: `Created the ${type} component "${created.name}".`,
          artifactType: "component",
          artifactId: created.id,
          slug: created.slug,
          plannedSlug: text(input.slug),
          title: created.name,
          type: created.type,
        },
        tokensIn: generation.tokensIn,
        tokensOut: generation.tokensOut,
      };
    }

    case "media": {
      const query = text(input.alt || input.prompt || input.slug, text(input.slug, "image"));
      const imported = await importImageFromProvider(env, query, actorId);
      let stored: { id: string; slug: string; url: string };
      let source = "generated";
      if (imported) {
        stored = imported;
        source = "imported";
      } else {
        const image = await generateImageDataUrl(env, imagePrompt(input), actorId);
        stored = await storeGeneratedImage(env, {
          slug: text(input.slug),
          dataUrl: image.dataUrl,
          altText: text(input.alt),
          filename: `${text(input.slug, "image")}.webp`,
          uploadedBy: actorId,
        });
      }
      return {
        output: {
          message: `${source === "imported" ? "Imported" : "Generated"} "${stored.slug}".`,
          artifactType: "media",
          artifactId: stored.id,
          slug: stored.slug,
          plannedSlug: text(input.slug),
          title: text(input.alt, stored.slug),
          path: stored.url,
          url: stored.url,
        },
        tokensIn: 0,
        tokensOut: 0,
      };
    }

    case "gallery": {
      const mediaSlugs = stringList(input.mediaSlugs);
      const items: Array<{ mediaId: string; caption: string; sortOrder: number }> = [];
      for (const [index, mediaSlug] of mediaSlugs.entries()) {
        const media = findArtifact(steps, "media", mediaSlug);
        if (!media?.artifactId) continue;
        items.push({ mediaId: media.artifactId, caption: media.title ?? "", sortOrder: index });
      }
      if (!items.length) {
        return {
          output: {
            skipped: true,
            message: "Skipped the gallery because none of its images were generated.",
          },
          tokensIn: 0,
          tokensOut: 0,
        };
      }
      const created = await createGallery(env, {
        name: text(input.name),
        slug: text(input.slug),
        description: text(input.description),
        layout: text(input.layout, "grid"),
        items,
      });
      return {
        output: {
          message: `Created gallery "${created.name}" with ${items.length} image${items.length === 1 ? "" : "s"}.`,
          artifactType: "gallery",
          artifactId: created.id,
          slug: created.slug,
          plannedSlug: text(input.slug),
          title: created.name,
        },
        tokensIn: 0,
        tokensOut: 0,
      };
    }

    case "post": {
      const config = await generatingConfig(env);
      const generation = await generatePost(env, config, input, context);
      const draft = generation.value;
      const categorySlug = text(input.categorySlug);
      const planCategory = plan.categories.find((category) => category.slug === categorySlug);
      const categoryId = planCategory ? await ensureCategory(env, planCategory.name, planCategory.slug) : null;
      const tagIds: string[] = [];
      for (const name of stringList(input.tagNames)) {
        const tagId = await ensureTag(env, name);
        if (tagId) tagIds.push(tagId);
      }
      const cover = text(input.coverMediaSlug);
      const coverMedia = cover ? findArtifact(steps, "media", cover) : null;
      const created = await createBlogDraft(
        env,
        {
          ...draft,
          title: text(input.title, draft.title),
          slug: text(input.slug, draft.slug),
          path: text(input.path, draft.path),
          coverMediaId: coverMedia?.artifactId ?? null,
          categoryId,
          tagIds,
        },
        actorId,
      );
      return {
        output: {
          message: `Drafted the article "${created.title}".`,
          artifactType: "post",
          artifactId: created.id,
          slug: created.slug,
          plannedSlug: text(input.slug),
          title: created.title,
          path: created.path,
        },
        tokensIn: generation.tokensIn,
        tokensOut: generation.tokensOut,
      };
    }

    case "plugin": {
      const config = await generatingConfig(env);
      const generation = await generatePlugin(env, config, input);
      const manifest = generation.value;
      const installed = await installPlugin(env, manifest, { source: "ai-builder" });
      const shortcodes = (manifest.shortcodes ?? []).map((shortcode) => `${manifest.slug}/${shortcode.name}`);
      return {
        output: {
          message: `Installed plugin "${manifest.name}".`,
          artifactType: "plugin",
          artifactId: installed.id,
          slug: installed.slug,
          plannedSlug: text(input.slug),
          title: manifest.name,
          shortcodes,
        },
        tokensIn: generation.tokensIn,
        tokensOut: generation.tokensOut,
      };
    }

    case "page": {
      const config = await generatingConfig(env);
      const generation = await generatePage(env, config, input, context);
      const draft = generation.value;
      const created = await createPageDraft(
        env,
        {
          ...draft,
          title: text(input.title, draft.title),
          slug: text(input.slug, draft.slug),
          path: text(input.path, draft.path),
        },
        actorId,
      );
      return {
        output: {
          message: `Drafted the page "${created.title}" at ${created.path}.`,
          artifactType: "page",
          artifactId: created.id,
          slug: created.slug,
          plannedSlug: text(input.slug),
          title: created.title,
          path: created.path,
        },
        tokensIn: generation.tokensIn,
        tokensOut: generation.tokensOut,
      };
    }

    case "appearance": {
      const result = await applyAppearance(env, steps);
      return {
        output: {
          message: result.notes.length
            ? `Applied header and footer defaults. ${result.notes.join(" ")}`
            : "Applied the new header and footer defaults.",
          notes: result.notes,
        },
        tokensIn: 0,
        tokensOut: 0,
      };
    }

    case "publish": {
      const pages = steps.filter((step) => step.status === "complete" && step.artifact_type === "page");
      const posts = steps.filter((step) => step.status === "complete" && step.artifact_type === "post");
      let published = 0;
      for (const step of pages) {
        const output = parseStepOutput(step);
        if (output.artifactId) {
          await publishPage(env, output.artifactId, origin);
          published += 1;
        }
      }
      for (const step of posts) {
        const output = parseStepOutput(step);
        if (output.artifactId) {
          await publishBlogPost(env, output.artifactId, origin);
          published += 1;
        }
      }
      await rebuildFeeds(env, origin);
      return {
        output: {
          message: `Published ${published} page${published === 1 ? "" : "s"} and article${published === 1 ? "" : "s"}.`,
          counts: { published },
        },
        tokensIn: 0,
        tokensOut: 0,
      };
    }

    default:
      throw new AppError(400, "unknown_step", `Unknown build step "${step.kind}"`);
  }
}

/* ------------------------------- lifecycle ------------------------------ */

export async function runBuildStep(
  env: Env,
  sessionId: string,
  stepId: string | null,
  origin: string,
): Promise<StepOutcome> {
  const session = await getBuildSession(env, sessionId);
  if (!session) throw new AppError(404, "build_not_found", "Build session not found");
  if (session.status === "cancelled" || session.status === "rolled_back") {
    throw new AppError(409, "build_closed", "This build session is closed");
  }

  let steps = await listBuildSteps(env, sessionId);
  const target = stepId
    ? steps.find((step) => step.id === stepId) ?? null
    : steps.find((step) => step.status === "pending" || step.status === "failed") ?? null;

  if (!target) {
    const final = await finalizeSession(env, sessionId, steps);
    return {
      step: steps[steps.length - 1] as BuildStepRow,
      steps,
      session: final,
      nextStepId: null,
      done: true,
    };
  }
  if (target.status === "running") {
    throw new AppError(409, "step_running", "That step is already running");
  }
  if (target.status === "complete") {
    throw new AppError(409, "step_complete", "That step is already complete");
  }
  const earlierOpen = steps.find(
    (step) => step.sequence < target.sequence && step.status !== "complete" && step.status !== "skipped",
  );
  if (earlierOpen) {
    throw new AppError(409, "step_order", `Finish "${earlierOpen.label}" first`);
  }

  steps = steps.map((step) => (step.id === target.id ? { ...step, status: "running" } : step));
  await touchStep(env, target.id, { status: "running", startedAt: now() });
  await updateSessionStatus(env, sessionId, "building");

  let output: StepOutput;
  let tokensIn = 0;
  let tokensOut = 0;
  let failed = false;
  let errorMessage = "";

  try {
    const result = await executeStep(env, session, target, steps, origin);
    output = result.output;
    tokensIn = result.tokensIn;
    tokensOut = result.tokensOut;
  } catch (error) {
    failed = true;
    errorMessage = error instanceof Error ? error.message : String(error);
    output = { message: errorMessage };
  }

  const completedAt = now();
  if (failed) {
    await touchStep(env, target.id, {
      status: "failed",
      output: { ...output, message: errorMessage },
      error: errorMessage,
      tokensIn,
      tokensOut,
      startedAt: target.started_at ?? now(),
      finishedAt: completedAt,
    });
    await addBuildMessage(env, sessionId, "assistant", `Step failed: ${target.label}\n\n${errorMessage}`);
  } else if (output.skipped) {
    await touchStep(env, target.id, {
      status: "skipped",
      output,
      tokensIn,
      tokensOut,
      startedAt: target.started_at ?? now(),
      finishedAt: completedAt,
    });
    await addBuildMessage(env, sessionId, "assistant", `${target.label}: ${output.message ?? "Skipped."}`);
  } else {
    await touchStep(env, target.id, {
      status: "complete",
      output,
      artifactType: output.artifactType ?? "",
      artifactId: output.artifactId ?? "",
      tokensIn,
      tokensOut,
      startedAt: target.started_at ?? now(),
      finishedAt: completedAt,
    });
    await addBuildMessage(env, sessionId, "assistant", `${target.label}: ${output.message ?? "Done."}`);
  }

  steps = await listBuildSteps(env, sessionId);
  const next = nextPending(steps.filter((step) => step.status !== "failed"));
  const sessionAfter = await finalizeSession(env, sessionId, steps);
  const updatedStep = steps.find((step) => step.id === target.id) as BuildStepRow;
  return {
    step: updatedStep,
    steps,
    session: sessionAfter,
    nextStepId: next?.id ?? null,
    done: steps.every((step) => stepIsTerminal(step.status)),
    ...(failed ? { error: errorMessage } : {}),
  };
}

export async function skipBuildStep(env: Env, sessionId: string, stepId: string): Promise<StepOutcome> {
  const session = await getBuildSession(env, sessionId);
  if (!session) throw new AppError(404, "build_not_found", "Build session not found");
  let steps = await listBuildSteps(env, sessionId);
  const target = steps.find((step) => step.id === stepId);
  if (!target) throw new AppError(404, "step_not_found", "Build step not found");
  if (target.status === "running") throw new AppError(409, "step_running", "Wait for the running step to finish");
  if (target.status === "cancelled") throw new AppError(409, "step_closed", "That step is already cancelled");

  await touchStep(env, target.id, {
    status: "skipped",
    output: { skipped: true, message: "Skipped by the operator." },
    finishedAt: now(),
  });
  await addBuildMessage(env, sessionId, "assistant", `${target.label}: skipped.`);
  steps = await listBuildSteps(env, sessionId);
  const next = nextPending(steps);
  const sessionAfter = await finalizeSession(env, sessionId, steps);
  return {
    step: steps.find((step) => step.id === stepId) as BuildStepRow,
    steps,
    session: sessionAfter,
    nextStepId: next?.id ?? null,
    done: steps.every((step) => stepIsTerminal(step.status)),
  };
}

export async function cancelBuild(env: Env, sessionId: string): Promise<BuildSessionRow> {
  const session = await getBuildSession(env, sessionId);
  if (!session) throw new AppError(404, "build_not_found", "Build session not found");
  await run(
    env.DB,
    "UPDATE ai_build_steps SET status = 'cancelled', updated_at = ? WHERE session_id = ? AND status IN ('pending', 'failed')",
    now(),
    sessionId,
  );
  await updateSessionStatus(env, sessionId, "cancelled");
  return (await getBuildSession(env, sessionId)) as BuildSessionRow;
}

export async function publishBuild(env: Env, sessionId: string, origin: string): Promise<{ published: number }> {
  const session = await getBuildSession(env, sessionId);
  if (!session) throw new AppError(404, "build_not_found", "Build session not found");
  const steps = await listBuildSteps(env, sessionId);
  let published = 0;
  for (const step of steps) {
    if (step.status !== "complete") continue;
    const output = parseStepOutput(step);
    if (!output.artifactId) continue;
    if (step.artifact_type === "page") {
      await publishPage(env, output.artifactId, origin);
      published += 1;
    } else if (step.artifact_type === "post") {
      await publishBlogPost(env, output.artifactId, origin);
      published += 1;
    }
  }
  await rebuildFeeds(env, origin);
  await addBuildMessage(env, sessionId, "assistant", `Published ${published} artifact${published === 1 ? "" : "s"}.`);
  return { published };
}

export interface RollbackResult {
  removed: Record<string, number>;
  notes: string[];
}

export async function rollbackBuild(env: Env, sessionId: string, origin: string): Promise<RollbackResult> {
  const session = await getBuildSession(env, sessionId);
  if (!session) throw new AppError(404, "build_not_found", "Build session not found");
  if (session.status === "building") throw new AppError(409, "build_running", "Wait for the build to stop before rolling back");
  const steps = await listBuildSteps(env, sessionId);
  const removed: Record<string, number> = {};
  const notes: string[] = [];

  for (const step of [...steps].reverse()) {
    if (step.status !== "complete" || !step.artifact_id) continue;
    const output = parseStepOutput(step);
    const id = step.artifact_id;
    switch (step.artifact_type) {
      case "page":
        await run(env.DB, "DELETE FROM page_revisions WHERE page_id = ?", id);
        await run(env.DB, "DELETE FROM pages WHERE id = ?", id);
        removed.pages = (removed.pages ?? 0) + 1;
        break;
      case "post":
        await run(env.DB, "DELETE FROM blog_post_tags WHERE post_id = ?", id);
        await run(env.DB, "DELETE FROM blog_posts WHERE id = ?", id);
        removed.posts = (removed.posts ?? 0) + 1;
        break;
      case "component":
        await run(env.DB, "DELETE FROM components WHERE id = ?", id);
        removed.components = (removed.components ?? 0) + 1;
        break;
      case "gallery":
        await run(env.DB, "DELETE FROM gallery_items WHERE gallery_id = ?", id);
        await run(env.DB, "DELETE FROM galleries WHERE id = ?", id);
        removed.galleries = (removed.galleries ?? 0) + 1;
        break;
      case "media": {
        const row = await first<{ kv_key: string }>(env.DB, "SELECT kv_key FROM media WHERE id = ?", id);
        if (row?.kv_key) await env.KV.delete(row.kv_key).catch(() => undefined);
        await run(env.DB, "DELETE FROM media WHERE id = ?", id);
        removed.images = (removed.images ?? 0) + 1;
        break;
      }
      case "plugin":
        notes.push(`Plugin "${output.slug ?? id}" was left installed; remove it from Plugins if you no longer want it.`);
        removed.pluginsKept = (removed.pluginsKept ?? 0) + 1;
        break;
      default:
        break;
    }
  }

  if (removed.pages || removed.posts) {
    try {
      await rebuildFeeds(env, origin);
    } catch {
      notes.push("The sitemap and RSS feeds will refresh on the next publish.");
    }
  }
  await updateSessionStatus(env, sessionId, "rolled_back");
  await addBuildMessage(env, sessionId, "assistant", "Rolled back the artifacts created by this build.");
  return { removed, notes };
}
