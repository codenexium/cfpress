import type { Env } from "../env";
import {
  aiConfigSchema,
  appearanceSchema,
  businessProfileSchema,
  emailConfigSchema,
  imageProviderSettingsSchema,
  securitySettingsSchema,
  updateConfigSchema,
  type AiConfig,
  type Appearance,
  type BusinessProfile,
  type EmailConfig,
  type ImageProviderSettings,
  type UpdateConfig,
} from "../../shared/schemas";
import { all, getSetting, getSettingString } from "../db/client";
import { DEFAULT_DESIGN_TOKENS } from "../../shared/constants";

export async function isSetupComplete(env: Env): Promise<boolean> {
  return getSetting<boolean>(env, "setup_complete", false);
}

export async function getBusinessProfile(env: Env): Promise<BusinessProfile> {
  const value = await getSetting<unknown>(env, "business_profile", {});
  return businessProfileSchema.parse(value);
}

export async function getAppearance(env: Env): Promise<Appearance> {
  const value = await getSetting<unknown>(env, "appearance", {});
  return appearanceSchema.parse(value);
}

export async function getEmailConfig(env: Env): Promise<EmailConfig> {
  const value = await getSetting<unknown>(env, "email_config", {});
  return emailConfigSchema.parse(value);
}

export async function getAiConfig(env: Env): Promise<AiConfig> {
  const value = await getSetting<unknown>(env, "ai_config", {});
  return aiConfigSchema.parse(value);
}

export async function getImageProviderConfig(
  env: Env,
): Promise<ImageProviderSettings> {
  const value = await getSetting<unknown>(env, "image_providers", {});
  return imageProviderSettingsSchema.parse(value);
}

export async function getUpdateConfig(env: Env): Promise<UpdateConfig> {
  const value = await getSetting<unknown>(env, "update_config", {});
  return updateConfigSchema.parse(value);
}

export async function getSecuritySettings(env: Env): Promise<{ sessionDays: number; canonicalHost: string }> {
  const value = await getSetting<unknown>(env, "security", {});
  return securitySettingsSchema.parse(value);
}

export async function siteName(env: Env): Promise<string> {
  return getSettingString(env, "site_name", "CFPress");
}

export async function siteTagline(env: Env): Promise<string> {
  return getSettingString(env, "site_tagline", "");
}

export async function siteUrl(env: Env): Promise<string> {
  return getSettingString(env, "site_url", "");
}

export async function canonicalHost(env: Env): Promise<string> {
  return getSettingString(env, "canonical_host", "");
}

export async function designTokens(env: Env): Promise<Record<string, string>> {
  const rows = await all<{ token_key: string; value: string }>(
    env.DB,
    "SELECT token_key, value FROM design_tokens ORDER BY category, token_key",
  );
  if (!rows.length) return { ...DEFAULT_DESIGN_TOKENS };
  return Object.fromEntries(rows.map((row) => [row.token_key, row.value]));
}

export function tokensToCssVariables(tokens: Record<string, string>): string {
  return Object.entries(tokens)
    .map(([key, value]) => `  --cf-${key}: ${value};`)
    .join("\n");
}
