import type { AuthUser, SessionData } from "../shared/types";

export interface EmailBinding {
  send(message: {
    from: string | { email: string; name?: string };
    to: string | string[];
    subject: string;
    html?: string;
    text?: string;
    replyTo?: string;
  }): Promise<unknown>;
}

export interface Env {
  DB: D1Database;
  KV: KVNamespace;
  ASSETS: Fetcher;
  AI?: Ai;
  EMAIL?: EmailBinding;
  APP_ENV?: string;
  DEV_AUTO_LOGIN?: string;
  CFPRESS_VERSION?: string;
  CFPRESS_ENCRYPTION_KEY?: string;
  SETUP_TOKEN?: string;
  SITE_DEFAULT_LOCALE?: string;
  MARKETPLACE_BASE_URL?: string;
  RELEASE_BASE_URL?: string;
  CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string };
}

export interface AppVariables {
  requestId: string;
  session: SessionData | null;
  user: AuthUser | null;
  authMethod: "session" | "api-key" | "setup" | "public";
  apiKeyScopes: string[];
}

export type AppEnv = { Bindings: Env; Variables: AppVariables };
