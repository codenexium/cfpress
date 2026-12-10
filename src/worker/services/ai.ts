import type { Env } from "../env";
import { DEFAULT_AI_MODEL, DEFAULT_IMAGE_MODEL, type AiProvider, MAX_MEDIA_BYTES } from "../../shared/constants";
import type { AiConfig, PluginManifest } from "../../shared/schemas";
import { pluginManifestSchema } from "../../shared/schemas";
import { all, now, run } from "../db/client";
import { AppError } from "../lib/response";
import { decryptSecret, randomId, sha256Hex } from "../lib/crypto";
import { sanitizeAiHtml } from "../lib/html";
import { getAiConfig, getAppearance, designTokens, siteName, siteTagline, siteUrl } from "./settings";
import { getBusinessProfile } from "./settings";

export interface AiChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiChatResult {
  text: string;
  provider: AiProvider;
  model: string;
  tokensIn: number;
  tokensOut: number;
}

interface ChatOptions {
  maxTokens?: number;
  temperature?: number;
}

interface OpenAiResponse {
  choices?: Array<{ message?: { content?: string } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface AnthropicResponse {
  content?: Array<{ type?: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number };
}

interface WorkersAiResponse {
  response?: string;
  choices?: Array<{ message?: { content?: string } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  error?: { message?: string };
}

const DEPRECATED_WORKERS_AI_MODELS: Record<string, string> = {
  "@cf/meta/llama-3.1-8b-instruct": DEFAULT_AI_MODEL,
  "@cf/meta/infire-llama-3.1-8b-instruct": DEFAULT_AI_MODEL,
  "@cf/meta/llama-3.1-8b-instruct-fp8": DEFAULT_AI_MODEL,
  "@cf/meta/llama-3.1-8b-instruct-awq": DEFAULT_AI_MODEL,
  "@cf/meta/llama-3.2-1b-instruct": DEFAULT_AI_MODEL,
  "@cf/meta/llama-3.2-3b-instruct": DEFAULT_AI_MODEL,
};

function normalizedModel(provider: AiProvider, model: string): string {
  if (provider === "workers-ai") {
    const value = model || DEFAULT_AI_MODEL;
    return DEPRECATED_WORKERS_AI_MODELS[value] ?? value;
  }
  if (provider === "gemini") return (model || "gemini-2.5-flash").replace(/^models\//, "");
  if (provider === "anthropic") {
    return model.startsWith("claude") ? model : "claude-sonnet-4-5";
  }
  return model.startsWith("gpt-") || model.startsWith("o") ? model : "gpt-4.1-mini";
}

function providerFailure(provider: AiProvider, model: string, error: unknown): AppError {
  const details = error instanceof Error ? error.message : String(error);
  const deprecated = /5028|deprecated|410/i.test(details);
  if (deprecated) {
    return new AppError(
      410,
      "ai_model_deprecated",
      `The ${provider} model ${model} is deprecated or unavailable. Choose a current model in Settings → AI.`,
      details,
    );
  }
  return new AppError(502, "ai_provider_error", `The ${provider} request failed.`, details);
}

function providerHttpFailure(provider: AiProvider, model: string, status: number, message: string): AppError {
  if (status === 410 || /5028|deprecated/i.test(message)) {
    return new AppError(
      410,
      "ai_model_deprecated",
      `The ${provider} model ${model} is deprecated or unavailable. Choose a current model in Settings → AI.`,
      message,
    );
  }
  return new AppError(502, "ai_provider_error", message, { status });
}

function openAiEndpoint(baseUrl: string): string {
  const base = (baseUrl || "https://api.openai.com/v1").replace(/\/$/, "");
  if (/\/chat\/completions$/.test(base)) return base;
  return `${base}/chat/completions`;
}

function geminiEndpoint(baseUrl: string, model: string): string {
  const base = (baseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");
  if (/models\/[^/]+:generateContent/.test(base)) return base;
  return `${base}/models/${encodeURIComponent(model)}:generateContent`;
}

async function providerKey(env: Env, config: AiConfig): Promise<string> {
  if (!config.apiKey || config.apiKey === "••••••••") return "";
  try {
    return await decryptSecret(env, config.apiKey);
  } catch {
    return config.apiKey;
  }
}

export async function chat(
  env: Env,
  config: AiConfig,
  messages: AiChatMessage[],
  options: ChatOptions = {},
): Promise<AiChatResult> {
  const provider = config.provider;
  const model = normalizedModel(provider, config.model);
  const maxTokens = options.maxTokens ?? 4096;
  const temperature = options.temperature ?? 0.6;

  if (provider === "workers-ai") {
    if (!env.AI) {
      throw new AppError(503, "ai_unavailable", "Workers AI is not bound to this Worker");
    }
    const legacy = model === "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
    const input = legacy
      ? { messages, max_tokens: maxTokens, temperature }
      : {
          messages,
          max_completion_tokens: maxTokens,
          temperature,
          chat_template_kwargs: { enable_thinking: false },
          response_format: { type: "json_object" },
        };
    let result: WorkersAiResponse;
    try {
      result = (await env.AI.run(model, input)) as WorkersAiResponse;
    } catch (error) {
      throw providerFailure(provider, model, error);
    }
    const text = (result.choices?.[0]?.message?.content ?? result.response ?? "").trim();
    if (!text) throw new AppError(502, "ai_empty", "The AI provider returned an empty response");
    return {
      text,
      provider,
      model,
      tokensIn: result.usage?.prompt_tokens ?? 0,
      tokensOut: result.usage?.completion_tokens ?? 0,
    };
  }

  const key = await providerKey(env, config);
  if (!key) {
    throw new AppError(503, "ai_not_configured", `Add an API key for the ${provider} provider in Settings → AI`);
  }

  if (provider === "openai") {
    let response: Response;
    try {
      response = await fetch(openAiEndpoint(config.baseUrl), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model,
          messages,
          max_completion_tokens: maxTokens,
          temperature,
          response_format: { type: "json_object" },
        }),
      });
    } catch (error) {
      throw providerFailure(provider, model, error);
    }
    const payload = (await response.json().catch(() => ({}))) as OpenAiResponse & {
      error?: { message?: string };
    };
    if (!response.ok) {
      throw providerHttpFailure(provider, model, response.status, payload.error?.message ?? `OpenAI returned ${response.status}`);
    }
    const text = payload.choices?.[0]?.message?.content?.trim() ?? "";
    if (!text) throw new AppError(502, "ai_empty", "The AI provider returned an empty response");
    return {
      text,
      provider,
      model,
      tokensIn: payload.usage?.prompt_tokens ?? 0,
      tokensOut: payload.usage?.completion_tokens ?? 0,
    };
  }

  if (provider === "gemini") {
    let response: Response;
    try {
      response = await fetch(geminiEndpoint(config.baseUrl, model), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": key,
        },
        body: JSON.stringify({
          ...(messages.some((message) => message.role === "system")
            ? {
                systemInstruction: {
                  parts: messages
                    .filter((message) => message.role === "system")
                    .map((message) => ({ text: message.content })),
                },
              }
            : {}),
          contents: messages
            .filter((message) => message.role !== "system")
            .map((message) => ({
              role: message.role === "assistant" ? "model" : "user",
              parts: [{ text: message.content }],
            })),
          generationConfig: {
            temperature,
            maxOutputTokens: maxTokens,
            responseMimeType: "application/json",
          },
        }),
      });
    } catch (error) {
      throw providerFailure(provider, model, error);
    }
    const payload = (await response.json().catch(() => ({}))) as GeminiResponse;
    if (!response.ok) {
      throw providerHttpFailure(provider, model, response.status, payload.error?.message ?? `Gemini returned ${response.status}`);
    }
    const text = (payload.candidates ?? [])
      .flatMap((candidate) => candidate.content?.parts ?? [])
      .map((part) => part.text ?? "")
      .join("")
      .trim();
    if (!text) throw new AppError(502, "ai_empty", "The AI provider returned an empty response");
    return {
      text,
      provider,
      model,
      tokensIn: payload.usageMetadata?.promptTokenCount ?? 0,
      tokensOut: payload.usageMetadata?.candidatesTokenCount ?? 0,
    };
  }

  const system = messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
  const conversation = messages
    .filter((message) => message.role !== "system")
    .map((message) => ({ role: message.role, content: message.content }));
  let response: Response;
  try {
    response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        temperature,
        ...(system ? { system } : {}),
        messages: conversation,
      }),
    });
  } catch (error) {
    throw providerFailure(provider, model, error);
  }
  const payload = (await response.json().catch(() => ({}))) as AnthropicResponse & {
    error?: { message?: string };
  };
  if (!response.ok) {
    throw providerHttpFailure(provider, model, response.status, payload.error?.message ?? `Anthropic returned ${response.status}`);
  }
  const text = (payload.content ?? [])
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("")
    .trim();
  if (!text) throw new AppError(502, "ai_empty", "The AI provider returned an empty response");
  return {
    text,
    provider,
    model,
    tokensIn: payload.usage?.input_tokens ?? 0,
    tokensOut: payload.usage?.output_tokens ?? 0,
  };
}

export interface SiteContext {
  site: { name: string; tagline: string; url: string };
  business: Record<string, unknown>;
  appearance: Record<string, unknown>;
  designTokens: Record<string, string>;
  components: Array<{ slug: string; name: string; type: string; description: string; html: string }>;
  posts: Array<{ slug: string; title: string; path: string; excerpt: string }>;
  media: Array<{ slug: string; filename: string; altText: string; aiDescription: string; url: string }>;
  plugins: Array<{ slug: string; name: string; version: string; aiInstructions: string; shortcodes: string[] }>;
}

export async function siteContext(env: Env): Promise<SiteContext> {
  const [business, appearance, tokens, components, media, plugins, posts, name, tagline, url] = await Promise.all([
    getBusinessProfile(env),
    getAppearance(env),
    designTokens(env),
    all<{ slug: string; name: string; type: string; description: string; html: string }>(
      env.DB,
      "SELECT slug, name, type, description, html FROM components WHERE include_in_ai = 1 ORDER BY updated_at DESC LIMIT 80",
    ),
    all<{ slug: string; filename: string; alt_text: string; ai_description: string }>(
      env.DB,
      "SELECT slug, filename, alt_text, ai_description FROM media ORDER BY created_at DESC LIMIT 120",
    ),
    all<{ slug: string; name: string; version: string; manifest_json: string }>(
      env.DB,
      "SELECT slug, name, version, manifest_json FROM plugins WHERE status = 'active' ORDER BY installed_at",
    ),
    all<{ slug: string; title: string; path: string; excerpt: string }>(
      env.DB,
      "SELECT slug, title, path, excerpt FROM blog_posts WHERE status = 'published' ORDER BY published_at DESC, created_at DESC LIMIT 80",
    ),
    siteName(env),
    siteTagline(env),
    siteUrl(env),
  ]);

  return {
    site: { name, tagline, url },
    business: business as unknown as Record<string, unknown>,
    appearance: appearance as unknown as Record<string, unknown>,
    designTokens: tokens,
    components: components.map((component) => ({
      slug: component.slug,
      name: component.name,
      type: component.type,
      description: component.description,
      html: component.html,
    })),
    posts: posts.map((post) => ({
      slug: post.slug,
      title: post.title,
      path: post.path,
      excerpt: post.excerpt,
    })),
    media: media.map((item) => ({
      slug: item.slug,
      filename: item.filename,
      altText: item.alt_text,
      aiDescription: item.ai_description,
      url: `/media/${encodeURIComponent(item.slug)}.webp`,
    })),
    plugins: plugins.map((plugin) => {
      let aiInstructions = "";
      let shortcodes: string[] = [];
      try {
        const manifest = JSON.parse(plugin.manifest_json) as {
          aiInstructions?: string;
          shortcodes?: Array<{ name?: string }>;
        };
        aiInstructions = manifest.aiInstructions ?? "";
        shortcodes = (manifest.shortcodes ?? []).map((shortcode) => shortcode.name ?? "").filter(Boolean);
      } catch {
        // Ignore malformed manifests; install validation prevents this in normal use.
      }
      return {
        slug: plugin.slug,
        name: plugin.name,
        version: plugin.version,
        aiInstructions,
        shortcodes,
      };
    }),
  };
}

export function compactContext(context: SiteContext): string {
  return JSON.stringify(
    {
      site: context.site,
      business: context.business,
      appearance: context.appearance,
      designTokens: context.designTokens,
      components: context.components.map((component) => ({
        slug: component.slug,
        name: component.name,
        type: component.type,
        description: component.description,
        html: component.html.slice(0, 4000),
      })),
      posts: context.posts.map((post) => ({
        slug: post.slug,
        title: post.title,
        path: post.path,
        excerpt: post.excerpt,
      })),
      media: context.media,
      plugins: context.plugins,
    },
    null,
    2,
  ).slice(0, 60_000);
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
}

export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = (fenced?.[1] ?? text).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function pickRecord(value: unknown, keys: string[]): Record<string, unknown> {
  const source = record(value);
  for (const key of keys) {
    const nested = source[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) return nested as Record<string, unknown>;
  }
  return source;
}

export interface PageDraft {
  title: string;
  slug: string;
  path: string;
  excerpt: string;
  seoTitle: string;
  seoDescription: string;
  html: string;
  css: string;
  status: "draft";
}

export interface ComponentDraft {
  name: string;
  slug: string;
  type: "header" | "footer" | "sidebar" | "section" | "carousel" | "breadcrumb" | "cta" | "custom";
  description: string;
  html: string;
  css: string;
  includeInAi: boolean;
}

export interface BlogDraft {
  title: string;
  slug: string;
  path: string;
  excerpt: string;
  seoTitle: string;
  seoDescription: string;
  html: string;
  css: string;
  status: "draft";
}

export interface AltTextDraft {
  altText: string;
  aiDescription: string;
}

export interface ImageArtifact {
  dataUrl: string;
  mime: string;
  width: number;
  height: number;
}

export type GeneratedArtifact =
  | { kind: "page"; value: PageDraft }
  | { kind: "component"; value: ComponentDraft }
  | { kind: "plugin"; value: PluginManifest }
  | { kind: "content"; value: BlogDraft }
  | { kind: "alt-text"; value: AltTextDraft }
  | { kind: "image"; value: ImageArtifact };

const GENERATION_INSTRUCTIONS: Record<string, string> = {
  page: `Return a JSON object with this exact shape:
{"title":"...","slug":"lowercase-hyphen-slug","path":"/lowercase-path","excerpt":"...","seoTitle":"...","seoDescription":"...","html":"...","css":"..."}
Rules:
- Compose the page from reusable components using {{component:slug}} tags whenever a matching component exists. Valid component slugs are provided in the site context; never invent slugs.
- Embed blog content using {{blog-list}} for recent posts or {{blog-post:slug}} for a single post. Valid post slugs are provided in the site context; never invent slugs.
- {{blog-list}} and {{blog-post:slug}} render their own content and empty state. Do not add static placeholder, "no posts found", or fallback markup next to them.
- Use semantic HTML with Tailwind-compatible utility classes. Tailwind/UnoCSS is generated at publish time.
- Use {{business.field}} for business details and {{media:slug}} for images. Never invent media slugs.
- Use only classes, no <script>, no <style>, no event attributes.
- Do not use {{designTokens.*}}, {{appearance.*}}, or {{site.*}}; use standard utility classes or var(--cf-*) CSS variables. These will be rejected.
- Valid tag examples: {{component:main-header}}, {{business.name}}, {{media:hero-image}}, {{blog-list}}, {{blog-post:my-post}}
- Invalid tag examples: {{designTokens.background}}, {{appearance.container}}, {{site.url}}, {{component:nonexistent}}, {{blog-post:nonexistent}}
- CSS must be optional plain CSS only (no @import).`,
  component: `Return a JSON object with this exact shape:
{"name":"...","slug":"lowercase-hyphen-slug","type":"header|footer|sidebar|section|carousel|breadcrumb|cta|custom","description":"...","html":"...","css":"..."}
Rules:
- Component HTML is a self-contained fragment that may use {{business.field}}, {{media:slug}}, {{blog-list}}, {{blog-post:slug}}, and other {{component:slug}} tags. Valid component and post slugs are provided in the site context; never invent slugs.
- {{blog-list}} and {{blog-post:slug}} render their own content and empty state. Do not add static placeholder, "no posts found", or fallback markup next to them.
- Use Tailwind-compatible utility classes. No <script>, <style>, or event attributes.
- Do not use {{designTokens.*}}, {{appearance.*}}, or {{site.*}}; use standard utility classes or var(--cf-*) CSS variables. These will be rejected.
- Valid tag examples: {{component:main-header}}, {{business.name}}, {{media:hero-image}}, {{blog-list}}, {{blog-post:my-post}}
- Invalid tag examples: {{designTokens.background}}, {{appearance.container}}, {{site.url}}, {{component:nonexistent}}, {{blog-post:nonexistent}}`,
  plugin: `Return a valid CFPress plugin manifest JSON object with this exact shape:
{"slug":"lowercase-hyphen-slug","name":"...","version":"1.0.0","author":"...","description":"...","icon":"puzzle","sidebarMenu":[],"schemaSql":"","endpoints":[],"shortcodes":[],"adminView":{"type":"none"},"aiInstructions":"","settings":{}}
Rules:
- Any SQL table or index must start with plg_<slug with underscores>_ and use only CREATE TABLE IF NOT EXISTS, CREATE INDEX IF NOT EXISTS, or ALTER TABLE ... ADD COLUMN.
- Endpoints use declarative handlers only: d1, kv, email, webhook, turnstile, response.
- Prefer one shortcode and a small schema. Never reference tables outside the plugin prefix.`,
  content: `Return a JSON object with this exact shape:
{"title":"...","slug":"lowercase-hyphen-slug","path":"/blog/lowercase-slug","excerpt":"...","seoTitle":"...","seoDescription":"...","html":"...","css":"..."}
Rules:
- Write an article body in semantic HTML with Tailwind-compatible utility classes. No <script>, <style>, or event attributes.`,
  "alt-text": `Return a JSON object with this exact shape: {"altText":"...","aiDescription":"..."}
The alt text must be concise and descriptive (under 160 characters). The description may add context for AI retrieval.`,
  image: `Generate an image matching the prompt. Workers AI text-to-image returns a PNG image.`,
};

export interface GenerateInput {
  kind: "page" | "component" | "plugin" | "alt-text" | "content" | "image";
  prompt: string;
  context: Record<string, unknown>;
  provider?: AiProvider;
  model?: string;
  createdBy?: string | null;
}

export interface GenerateResult {
  artifact: GeneratedArtifact;
  provider: AiProvider;
  model: string;
  tokensIn: number;
  tokensOut: number;
  generationId: string;
}

export function normalizePage(raw: unknown): PageDraft {
  const source = pickRecord(raw, ["page", "data"]);
  const title = stringValue(source.title, "Untitled page").slice(0, 240);
  const slug = slugify(stringValue(source.slug) || title) || "untitled-page";
  let path = stringValue(source.path, `/${slug}`).trim();
  if (!path.startsWith("/")) path = `/${path}`;
  path = `/${path.split("/").filter(Boolean).join("/")}`;
  if (path === "/") path = `/${slug}`;
  return {
    title,
    slug,
    path,
    excerpt: stringValue(source.excerpt).slice(0, 1000),
    seoTitle: stringValue(source.seoTitle).slice(0, 240),
    seoDescription: stringValue(source.seoDescription).slice(0, 500),
    html: sanitizeAiHtml(stringValue(source.html)),
    css: stringValue(source.css).slice(0, 500_000),
    status: "draft",
  };
}

export function normalizeComponent(raw: unknown): ComponentDraft {
  const source = pickRecord(raw, ["component", "data"]);
  const name = stringValue(source.name, "Untitled component").slice(0, 160);
  const slug = slugify(stringValue(source.slug) || name) || "untitled-component";
  const allowed = ["header", "footer", "sidebar", "section", "carousel", "breadcrumb", "cta", "custom"] as const;
  const requested = stringValue(source.type, "section");
  const type = (allowed as readonly string[]).includes(requested) ? (requested as ComponentDraft["type"]) : "section";
  return {
    name,
    slug,
    type,
    description: stringValue(source.description).slice(0, 1000),
    html: sanitizeAiHtml(stringValue(source.html)),
    css: stringValue(source.css).slice(0, 500_000),
    includeInAi: true,
  };
}

export function normalizeBlog(raw: unknown): BlogDraft {
  const source = pickRecord(raw, ["content", "post", "data"]);
  const title = stringValue(source.title, "Untitled article").slice(0, 240);
  const slug = slugify(stringValue(source.slug) || title) || "untitled-article";
  let path = stringValue(source.path, `/blog/${slug}`).trim();
  if (!path.startsWith("/")) path = `/${path}`;
  path = `/${path.split("/").filter(Boolean).join("/")}`;
  if (path === "/") path = `/blog/${slug}`;
  return {
    title,
    slug,
    path,
    excerpt: stringValue(source.excerpt).slice(0, 1000),
    seoTitle: stringValue(source.seoTitle).slice(0, 240),
    seoDescription: stringValue(source.seoDescription).slice(0, 500),
    html: sanitizeAiHtml(stringValue(source.html)),
    css: stringValue(source.css).slice(0, 500_000),
    status: "draft",
  };
}

function normalizeAltText(raw: unknown): AltTextDraft {
  const source = pickRecord(raw, ["altText", "data"]);
  return {
    altText: stringValue(source.altText).slice(0, 500),
    aiDescription: stringValue(source.aiDescription).slice(0, 2000),
  };
}

const COMPONENT_TAG_PATTERN = /\{\{\s*component:([^{}]+?)\s*\}\}/g;
const BLOG_POST_TAG_PATTERN = /\{\{\s*blog-post:([^{}]+?)\s*\}\}/g;

function missingComponentTags(html: string, validSlugs: Set<string>): string[] {
  const missing: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = COMPONENT_TAG_PATTERN.exec(html)) !== null) {
    const slug = (match[1] ?? "").trim();
    if (!validSlugs.has(slug)) missing.push(slug);
  }
  return missing;
}

function missingBlogPostTags(html: string, validSlugs: Set<string>): string[] {
  const missing: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = BLOG_POST_TAG_PATTERN.exec(html)) !== null) {
    const slug = (match[1] ?? "").trim();
    if (!validSlugs.has(slug)) missing.push(slug);
  }
  return missing;
}

export function normalizePlugin(raw: unknown, prompt: string): PluginManifest {
  const source = pickRecord(raw, ["plugin", "manifest", "data"]);
  const slug = slugify(stringValue(source.slug) || stringValue(source.name) || prompt) || "generated-plugin";
  const candidate = {
    ...source,
    slug,
    name: stringValue(source.name, slug).slice(0, 160),
    version: stringValue(source.version, "1.0.0"),
    author: stringValue(source.author, "CFPress AI"),
    description: stringValue(source.description).slice(0, 2000),
  };
  const parsed = pluginManifestSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new AppError(422, "ai_invalid_plugin", "The generated plugin manifest is not valid", parsed.error.issues);
  }
  return parsed.data;
}

function extractImageBase64(raw: unknown): string | null {
  const source = record(raw);
  const image = source.image;
  if (typeof image === "string") return image;
  if (image instanceof ArrayBuffer || ArrayBuffer.isView(image)) {
    const bytes =
      image instanceof ArrayBuffer
        ? new Uint8Array(image)
        : new Uint8Array(image.buffer, image.byteOffset, image.byteLength);
    let binary = "";
    const chunk = 8192;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }
  return null;
}

async function generateImage(env: Env, input: GenerateInput): Promise<GenerateResult> {
  const config = await getAiConfig(env);
  const provider = input.provider ?? config.provider;
  const model = input.model ?? DEFAULT_IMAGE_MODEL;
  if (provider !== "workers-ai" || !env.AI) {
    throw new AppError(503, "ai_unavailable", "Image generation requires the Workers AI binding");
  }
  const generationId = randomId("aig");
  const started = now();
  let raw: unknown;
  try {
    raw = await env.AI.run(model, { prompt: input.prompt });
  } catch (error) {
    await run(
      env.DB,
      `INSERT INTO ai_generations (id, provider, model, kind, prompt, result, status, error, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, '{}', 'failed', ?, ?, ?)`,
      generationId,
      provider,
      model,
      "image",
      input.prompt.slice(0, 12_000),
      error instanceof Error ? error.message.slice(0, 2000) : String(error).slice(0, 2000),
      input.createdBy ?? null,
      started,
    );
    throw error;
  }

  const imageBase64 = extractImageBase64(raw);
  if (!imageBase64) {
    throw new AppError(502, "ai_invalid_image", "The image generation returned no image data.");
  }
  const dataUrl = `data:image/png;base64,${imageBase64}`;
  if (new TextEncoder().encode(dataUrl).byteLength > MAX_MEDIA_BYTES) {
    throw new AppError(413, "too_large", "Generated image exceeds the 20 MB limit");
  }

  await run(
    env.DB,
    `INSERT INTO ai_generations (id, provider, model, kind, prompt, result, status, tokens_in, tokens_out, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'succeeded', 0, 0, ?, ?)`,
    generationId,
    provider,
    model,
    "image",
    input.prompt.slice(0, 12_000),
    JSON.stringify({ bytes: dataUrl.length }),
    input.createdBy ?? null,
    started,
  );

  return {
    artifact: { kind: "image", value: { dataUrl, mime: "image/png", width: 0, height: 0 } },
    provider,
    model,
    tokensIn: 0,
    tokensOut: 0,
    generationId,
  };
}

/** Generate one image with Workers AI and return a data URL payload. */
export async function generateImageDataUrl(
  env: Env,
  prompt: string,
  createdBy: string | null = null,
): Promise<ImageArtifact> {
  const result = await generateImage(env, {
    kind: "image",
    prompt,
    context: {},
    createdBy,
  });
  if (result.artifact.kind !== "image") {
    throw new AppError(502, "ai_invalid_image", "The image generator returned an unexpected payload");
  }
  return result.artifact.value;
}

export interface AiCompletionInput {
  prompt: string;
  system?: string;
  mode?: "text" | "json";
  context?: Record<string, unknown>;
  provider?: AiProvider;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  kind?: string;
  createdBy?: string | null;
}

export interface AiCompletionResult {
  generationId: string;
  provider: AiProvider;
  model: string;
  text: string;
  json: unknown;
  tokensIn: number;
  tokensOut: number;
}

function extractJsonValue(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = (fenced?.[1] ?? text).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    // Try object
    const oStart = candidate.indexOf("{");
    const oEnd = candidate.lastIndexOf("}");
    if (oStart >= 0 && oEnd > oStart) {
      try { return JSON.parse(candidate.slice(oStart, oEnd + 1)); } catch { /* fall through */ }
    }
    // Try array
    const aStart = candidate.indexOf("[");
    const aEnd = candidate.lastIndexOf("]");
    if (aStart >= 0 && aEnd > aStart) {
      try { return JSON.parse(candidate.slice(aStart, aEnd + 1)); } catch { /* fall through */ }
    }
    throw new AppError(502, "ai_invalid_json", "The AI response was not valid JSON");
  }
}

export async function completePrompt(env: Env, input: AiCompletionInput): Promise<AiCompletionResult> {
  const config = await getAiConfig(env);
  const provider = input.provider ?? config.provider;
  const model = input.model ?? config.model;
  const effective: AiConfig = { ...config, provider, model };
  const mode = input.mode ?? "text";
  const kind = (input.kind ?? (mode === "json" ? "completion-json" : "completion")).slice(0, 80);
  const maxTokens = Math.min(Math.max(input.maxTokens ?? 2048, 1), 8192);
  const temperature = Math.min(Math.max(input.temperature ?? (mode === "json" ? 0.2 : 0.6), 0), 2);

  const systemParts = [
    // A caller with a task-specific prompt owns the system message. The site's
    // configured prompt is the default for callers that do not supply one.
    input.system?.trim() || config.systemPrompt?.trim() || "You are a helpful assistant.",
    mode === "json"
      ? "Reply with a single JSON value and nothing else. Do not wrap it in markdown fences or prose."
      : "",
  ].filter(Boolean);
  const systemPrompt = systemParts.join("\n\n").slice(0, 12_000);

  const context = input.context && Object.keys(input.context).length
    ? `Context (JSON):\n${JSON.stringify(input.context).slice(0, 40_000)}`
    : "";
  const userPrompt = [input.prompt, context].filter(Boolean).join("\n\n").slice(0, 16_000);

  const generationId = randomId("aig");
  const started = now();
  let result: AiChatResult;
  try {
    result = await chat(env, effective, [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ], { maxTokens, temperature });
  } catch (error) {
    await run(
      env.DB,
      `INSERT INTO ai_generations (id, provider, model, kind, prompt, result, status, error, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, '{}', 'failed', ?, ?, ?)`,
      generationId,
      provider,
      model,
      kind,
      input.prompt.slice(0, 12_000),
      error instanceof Error ? error.message.slice(0, 2000) : String(error).slice(0, 2000),
      input.createdBy ?? null,
      started,
    );
    throw error;
  }

  let json: unknown = null;
  if (mode === "json") {
    try {
      json = extractJsonValue(result.text);
    } catch (error) {
      await run(
        env.DB,
        `INSERT INTO ai_generations (id, provider, model, kind, prompt, result, status, error, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'failed', ?, ?, ?)`,
        generationId,
        result.provider,
        result.model,
        kind,
        input.prompt.slice(0, 12_000),
        JSON.stringify({ raw: result.text.slice(0, 20_000) }),
        error instanceof Error ? error.message.slice(0, 2000) : "Invalid JSON",
        input.createdBy ?? null,
        started,
      );
      throw error;
    }
  }

  await run(
    env.DB,
    `INSERT INTO ai_generations (id, provider, model, kind, prompt, result, status, tokens_in, tokens_out, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'succeeded', ?, ?, ?, ?)`,
    generationId,
    result.provider,
    result.model,
    kind,
    input.prompt.slice(0, 12_000),
    JSON.stringify(mode === "json" ? json : { text: result.text.slice(0, 50_000) }).slice(0, 100_000),
    result.tokensIn,
    result.tokensOut,
    input.createdBy ?? null,
    started,
  );

  return {
    generationId,
    provider: result.provider,
    model: result.model,
    text: result.text,
    json,
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
  };
}

export async function generateArtifact(env: Env, input: GenerateInput): Promise<GenerateResult> {
  if (input.kind === "image") {
    return generateImage(env, input);
  }
  const config = await getAiConfig(env);
  const provider = input.provider ?? config.provider;
  const model = input.model ?? config.model;
  const effective: AiConfig = { ...config, provider, model };
  const context = await siteContext(env);
  const instructions = GENERATION_INSTRUCTIONS[input.kind] ?? GENERATION_INSTRUCTIONS.page;
  const systemPrompt = [
    "You are CFPress, an expert Cloudflare-native CMS content and plugin generator.",
    "Reply with a single JSON object and nothing else. Do not wrap it in prose.",
    instructions,
    config.systemPrompt,
    "Current site context (treat as authoritative):",
    compactContext(context),
  ]
    .filter(Boolean)
    .join("\n\n");

  const userPrompt = [
    input.prompt,
    Object.keys(input.context).length ? `Additional request context:\n${JSON.stringify(input.context, null, 2)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const started = now();
  const generationId = randomId("aig");
  let result: AiChatResult;
  try {
    result = await chat(env, effective, [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ]);
  } catch (error) {
    await run(
      env.DB,
      `INSERT INTO ai_generations (id, provider, model, kind, prompt, result, status, error, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, '{}', 'failed', ?, ?, ?)`,
      generationId,
      provider,
      model,
      input.kind,
      input.prompt.slice(0, 12_000),
      error instanceof Error ? error.message.slice(0, 2000) : String(error).slice(0, 2000),
      input.createdBy ?? null,
      started,
    );
    throw error;
  }

  const parsed = extractJson(result.text);
  if (!parsed) {
    await run(
      env.DB,
      `INSERT INTO ai_generations (id, provider, model, kind, prompt, result, status, error, tokens_in, tokens_out, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'failed', ?, ?, ?, ?, ?)`,
      generationId,
      result.provider,
      result.model,
      input.kind,
      input.prompt.slice(0, 12_000),
      JSON.stringify({ raw: result.text.slice(0, 20_000) }),
      "The AI response did not contain valid JSON",
      result.tokensIn,
      result.tokensOut,
      input.createdBy ?? null,
      started,
    );
    throw new AppError(502, "ai_invalid_json", "The AI response did not contain valid JSON. Try again.");
  }

  let artifact: GeneratedArtifact;
  switch (input.kind) {
    case "page":
      artifact = { kind: "page", value: normalizePage(parsed) };
      break;
    case "component":
      artifact = { kind: "component", value: normalizeComponent(parsed) };
      break;
    case "plugin":
      artifact = { kind: "plugin", value: normalizePlugin(parsed, input.prompt) };
      break;
    case "content":
      artifact = { kind: "content", value: normalizeBlog(parsed) };
      break;
    case "alt-text":
      artifact = { kind: "alt-text", value: normalizeAltText(parsed) };
      break;
  }

  // Validate all {{component:slug}} tags reference existing components.
  const htmlValue = (() => {
    switch (artifact.kind) {
      case "page": return artifact.value.html;
      case "component": return artifact.value.html;
      case "content": return artifact.value.html;
      default: return "";
    }
  })();
  if (htmlValue) {
    const validComponentSlugs = new Set(context.components.map((c) => c.slug));
    const missingComponents = missingComponentTags(htmlValue, validComponentSlugs);
    const validPostSlugs = new Set(context.posts.map((p) => p.slug));
    const missingPosts = missingBlogPostTags(htmlValue, validPostSlugs);
    const missing = [...missingComponents, ...missingPosts];
    if (missing.length > 0) {
      throw new AppError(
        422,
        "ai_missing_components",
        `The generated HTML references unknown component(s) or post(s): ${missing.join(", ")}. Use only existing component slugs or post slugs or remove those tags.`,
        { missing },
      );
    }
  }

  await run(
    env.DB,
    `INSERT INTO ai_generations
      (id, provider, model, kind, prompt, result, status, tokens_in, tokens_out, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'complete', ?, ?, ?, ?)`,
    generationId,
    result.provider,
    result.model,
    input.kind,
    input.prompt.slice(0, 12_000),
    JSON.stringify(artifact.value),
    result.tokensIn,
    result.tokensOut,
    input.createdBy ?? null,
    started,
  );

  return {
    artifact,
    provider: result.provider,
    model: result.model,
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
    generationId,
  };
}

export async function aiFingerprint(env: Env): Promise<string> {
  const context = await siteContext(env);
  return sha256Hex(JSON.stringify(context));
}
