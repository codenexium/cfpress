import type { Env } from "../env";
import type { AiProvider } from "../../shared/constants";
import { decryptSecret, sha256Hex } from "../lib/crypto";
import { getAiConfig } from "./settings";

export interface AiModelOption {
  id: string;
  label: string;
  createdAt: string | null;
}

export interface AiModelListResult {
  provider: AiProvider;
  models: AiModelOption[];
  source: string;
  refreshedAt: number;
  cached: boolean;
  warning: string;
}

const CACHE_TTL_SECONDS = 6 * 60 * 60;
const GITHUB_HEADERS = {
  "user-agent": "cfpress-model-catalog",
  accept: "application/vnd.github+json",
};

const FALLBACK_MODELS: Record<AiProvider, AiModelOption[]> = {
  "workers-ai": [
    { id: "@cf/google/gemma-4-26b-a4b-it", label: "Gemma 4 26B A4B IT", createdAt: "2026-04-02" },
    { id: "@cf/qwen/qwen3.8-27b", label: "Qwen 3.8 27B", createdAt: "2026-04-01" },
    { id: "@cf/deepseek-ai/deepseek-v4.1-flash-1017", label: "DeepSeek V4.1 Flash", createdAt: "2026-10-17" },
    { id: "@cf/zai-org/glm-5.3", label: "GLM 5.3", createdAt: "2026-10-01" },
  ],
  openai: [
    { id: "gpt-4.1-mini", label: "GPT-4.1 mini", createdAt: null },
    { id: "gpt-4.1", label: "GPT-4.1", createdAt: null },
    { id: "gpt-4o-mini", label: "GPT-4o mini", createdAt: null },
  ],
  anthropic: [
    { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5", createdAt: null },
    { id: "claude-opus-4-1", label: "Claude Opus 4.1", createdAt: null },
  ],
  gemini: [
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", createdAt: null },
    { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", createdAt: null },
    { id: "gemini-2.0-flash", label: "Gemini 2.0 Flash", createdAt: null },
  ],
};

async function fetchJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  const response = await fetch(url, { headers, cf: { cacheTtl: 300 } });
  if (!response.ok) {
    throw new Error(`Model source returned ${response.status}`);
  }
  return (await response.json()) as T;
}

function sortModels(models: AiModelOption[]): AiModelOption[] {
  const seen = new Set<string>();
  return models
    .filter((model) => model.id && !seen.has(model.id) && Boolean(seen.add(model.id)))
    .sort((a, b) => {
      if (a.createdAt && b.createdAt && a.createdAt !== b.createdAt) {
        return b.createdAt.localeCompare(a.createdAt);
      }
      if (a.createdAt && !b.createdAt) return -1;
      if (!a.createdAt && b.createdAt) return 1;
      const aVersion = (a.id.match(/\d+(?:\.\d+)*/g) ?? []).join(".");
      const bVersion = (b.id.match(/\d+(?:\.\d+)*/g) ?? []).join(".");
      return bVersion.localeCompare(aVersion, undefined, { numeric: true }) || b.id.localeCompare(a.id);
    })
    .slice(0, 80);
}

interface WorkersAiFile {
  name: string;
  download_url: string | null;
}

interface WorkersAiModel {
  name?: string;
  deprecated?: boolean;
  task?: { name?: string };
  created_at?: string;
  properties?: Array<{ property_id: string; value: unknown }>;
  schema?: { input?: unknown };
}

async function fetchWorkersAiModels(): Promise<AiModelOption[]> {
  const directory = await fetchJson<WorkersAiFile[]>(
    "https://api.github.com/repos/cloudflare/cloudflare-docs/contents/src/content/workers-ai-models?ref=production",
    GITHUB_HEADERS,
  );
  const files = directory.filter((file) => file.name.endsWith(".json") && file.download_url);
  const models: AiModelOption[] = [];
  const deadline = Date.now();
  for (let index = 0; index < files.length; index += 16) {
    const batch = files.slice(index, index + 16);
    const results = await Promise.allSettled(
      batch.map(async (file) => fetchJson<WorkersAiModel>(file.download_url as string, GITHUB_HEADERS)),
    );
    for (const result of results) {
      if (result.status !== "fulfilled") continue;
      const model = result.value;
      if (!model.name || model.deprecated === true || model.task?.name !== "Text Generation") continue;
      const input = JSON.stringify(model.schema?.input ?? {});
      if (!input.includes('"messages"') && !input.includes('"prompt"')) continue;
      const deprecated = (model.properties ?? []).find((property) => property.property_id.includes("deprecat"));
      if (deprecated && typeof deprecated.value === "string" && Date.parse(deprecated.value) <= deadline) continue;
      models.push({
        id: model.name,
        label: model.name.split("/").at(-1) ?? model.name,
        createdAt: model.created_at ?? null,
      });
    }
  }
  return sortModels(models);
}

async function resolveApiKey(env: Env): Promise<string> {
  const config = await getAiConfig(env);
  if (!config.apiKey || config.apiKey === "••••••••") return "";
  try {
    return await decryptSecret(env, config.apiKey);
  } catch {
    return config.apiKey;
  }
}

interface OpenAiModel {
  id: string;
  created?: number;
}

async function fetchOpenAiModels(baseUrl: string, key: string): Promise<AiModelOption[]> {
  const base = (baseUrl || "https://api.openai.com/v1").replace(/\/$/, "");
  const payload = await fetchJson<{ data?: OpenAiModel[]; error?: { message?: string } }>(
    `${base}/models`,
    { authorization: `Bearer ${key}` },
  );
  return sortModels(
    (payload.data ?? [])
      .filter((model) => /^(gpt|o\d|chatgpt)/i.test(model.id))
      .filter((model) => !/(embedding|audio|image|moderation|realtime|transcribe|tts)/i.test(model.id))
      .map((model) => ({
        id: model.id,
        label: model.id,
        createdAt: model.created ? new Date(model.created * 1000).toISOString() : null,
      })),
  );
}

interface AnthropicModel {
  id: string;
  display_name?: string;
  created_at?: string;
}

async function fetchAnthropicModels(key: string): Promise<AiModelOption[]> {
  const payload = await fetchJson<{ data?: AnthropicModel[]; error?: { message?: string } }>(
    "https://api.anthropic.com/v1/models",
    { "x-api-key": key, "anthropic-version": "2023-06-01" },
  );
  return sortModels(
    (payload.data ?? [])
      .filter((model) => model.id.startsWith("claude-"))
      .map((model) => ({
        id: model.id,
        label: model.display_name || model.id,
        createdAt: model.created_at ?? null,
      })),
  );
}

interface GeminiModel {
  name?: string;
  displayName?: string;
  supportedGenerationMethods?: string[];
}

async function fetchGeminiModels(baseUrl: string, key: string): Promise<AiModelOption[]> {
  const base = (baseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");
  const payload = await fetchJson<{ models?: GeminiModel[]; error?: { message?: string } }>(
    `${base}/models`,
    { "x-goog-api-key": key },
  );
  return sortModels(
    (payload.models ?? [])
      .filter((model) => model.name?.startsWith("models/"))
      .filter((model) => model.supportedGenerationMethods?.includes("generateContent"))
      .filter((model) => !/(embedding|imagen|veo|tts)/i.test(model.name ?? ""))
      .map((model) => {
        const id = (model.name ?? "").replace(/^models\//, "");
        return { id, label: model.displayName || id, createdAt: null };
      }),
  );
}

async function cacheKey(env: Env, provider: AiProvider): Promise<string> {
  const config = await getAiConfig(env);
  const suffix = provider === "workers-ai" ? "" : await sha256Hex(`${config.baseUrl}|${config.apiKey}`);
  return `ai-models:${provider}:${suffix}`;
}

export async function listAiModels(env: Env, provider: AiProvider, force = false): Promise<AiModelListResult> {
  const key = await cacheKey(env, provider);
  if (!force) {
    const cached = await env.KV.get<AiModelListResult>(key, "json");
    if (cached?.models?.length) return { ...cached, cached: true };
  }

  let source = "";
  let models: AiModelOption[] = [];
  let warning = "";
  try {
    if (provider === "workers-ai") {
      models = await fetchWorkersAiModels();
      source = "Cloudflare Workers AI model catalog";
    } else {
      const config = await getAiConfig(env);
      const apiKey = await resolveApiKey(env);
      if (!apiKey) {
        warning = `Save a ${provider === "gemini" ? "Gemini" : provider === "openai" ? "OpenAI" : "Anthropic"} API key in Settings → AI to fetch the live model list.`;
      } else if (provider === "openai") {
        models = await fetchOpenAiModels(config.baseUrl, apiKey);
        source = "OpenAI models API";
      } else if (provider === "anthropic") {
        models = await fetchAnthropicModels(apiKey);
        source = "Anthropic models API";
      } else {
        models = await fetchGeminiModels(config.baseUrl, apiKey);
        source = "Google Generative Language API";
      }
    }
    if (!models.length) warning ||= "The live catalog was empty; showing recommended models instead.";
  } catch (error) {
    warning = error instanceof Error ? error.message : String(error);
  }

  const result: AiModelListResult = {
    provider,
    models: sortModels(models.length ? models : FALLBACK_MODELS[provider]),
    source: source || "CFPress recommended models",
    refreshedAt: Date.now(),
    cached: false,
    warning,
  };
  await env.KV.put(key, JSON.stringify(result), { expirationTtl: CACHE_TTL_SECONDS });
  return result;
}
