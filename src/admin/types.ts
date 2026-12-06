import type { BlogListSettings, CollectionLayout, GallerySettings } from "../shared/collection";

export type { BlogListSettings, GallerySettings, CollectionLayout };

export type Tone = "neutral" | "success" | "danger" | "warning" | "info";

export interface ApiFailurePayload {
  code: string;
  message: string;
  details?: unknown;
}

export interface SessionInfo {
  authenticated: boolean;
  user: { id: string; email: string; name: string; role: "owner" | "admin" } | null;
  csrf: string | null;
  setupComplete: boolean;
  siteName: string;
  devAutoLogin?: boolean;
  pluginNav: Array<{ slug: string; label: string; icon: string; route: string }>;
}

export interface ProvidersInfo {
  passkeys: boolean;
  email: boolean;
  emailProvider: string;
}

export interface DashboardStats {
  pages: number;
  posts: number;
  components: number;
  media: number;
  activePlugins: number;
  users: number;
  drafts: number;
}

export interface DashboardData {
  stats: DashboardStats;
  activity: Array<{
    id: string;
    actor: string;
    action: string;
    entityType: string;
    entityId: string;
    createdAt: string;
  }>;
  updates: Array<{ fromVersion: string; toVersion: string; status: string; createdAt: string }>;
  site: { name: string; tagline: string; url: string };
}

export interface Paged<T> {
  items: T[];
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

export interface PageView {
  id: string;
  slug: string;
  path: string;
  title: string;
  html: string;
  css: string;
  excerpt: string;
  seoTitle: string;
  seoDescription: string;
  ogImage: string;
  status: "draft" | "published";
  template: "page" | "landing" | "system";
  includeHeader: boolean;
  includeFooter: boolean;
  allowScripts: boolean;
  publishedVersion: number;
  publishedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ComponentView {
  id: string;
  slug: string;
  name: string;
  type: string;
  description: string;
  html: string;
  css: string;
  includeInAi: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface PostView {
  id: string;
  slug: string;
  path: string;
  title: string;
  excerpt: string;
  html: string;
  css: string;
  coverMediaId: string | null;
  categoryId: string | null;
  categoryName: string | null;
  status: "draft" | "published";
  seoTitle: string;
  seoDescription: string;
  includeHeader: boolean;
  includeFooter: boolean;
  allowScripts: boolean;
  publishedVersion: number;
  publishedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface TaxonomyView {
  id: string;
  slug: string;
  name: string;
  description?: string;
}

export interface GalleryItemView {
  id?: string;
  mediaId: string;
  caption: string;
  sortOrder: number;
}

export interface GalleryView {
  id: string;
  slug: string;
  name: string;
  description: string;
  layout: CollectionLayout;
  settings: GallerySettings;
  items: GalleryItemView[];
  createdAt: string | null;
  updatedAt: string | null;
}

export interface MediaView {
  id: string;
  slug: string;
  filename: string;
  mime_type: string;
  width: number;
  height: number;
  size_bytes: number;
  alt_text: string;
  ai_description: string;
  url: string;
  thumbnailUrl: string;
  created_at: number;
  updated_at: number;
}

export interface PluginManifestView {
  slug: string;
  name: string;
  version: string;
  author: string;
  description: string;
  icon: string;
  sidebarMenu: Array<{ label: string; icon: string; route: string }>;
  schemaSql: string;
  endpoints: Array<{ method: string; path: string; auth: string; turnstile: boolean }>;
  shortcodes: Array<{ name: string; description: string; html: string; css: string; js: string }>;
  adminView:
    | { type: "none" }
    | {
        type: "schema";
        title: string;
        fields: Array<{
          name: string;
          label: string;
          type: string;
          options: string[];
          required: boolean;
        }>;
        submitEndpoint: string;
      }
    | { type: "iframe"; url: string; height: number };
  aiInstructions: string;
  settings: Record<string, unknown>;
}

export interface PluginView {
  id: string;
  slug: string;
  name: string;
  version: string;
  author: string;
  description: string;
  status: "active" | "disabled";
  licenseStatus: string;
  installedAt: string;
  updatedAt: string;
  manifest: PluginManifestView | null;
}

export interface AppearanceData {
  tokens: Record<string, string>;
  appearance: {
    containerWidth: string;
    globalCss: string;
    fonts: string[];
    defaultHeaderComponent: string;
    defaultFooterComponent: string;
  };
  components: Array<{ id: string; slug: string; name: string; type: string }>;
}

export interface BusinessProfile {
  businessType: string;
  businessName: string;
  ownerName: string;
  tagline: string;
  brandVoice: string;
  yearEstablished: string;
  address: string;
  city: string;
  state: string;
  country: string;
  mapEmbed: string;
  email: string;
  phone: string;
  whatsapp: string;
  workingHours: string;
  socials: Record<string, string>;
  products: Array<{
    name: string;
    category: string;
    price: string;
    description: string;
    features: string[];
    ctaUrl: string;
  }>;
}

export interface EmailConfigView {
  provider: string;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  apiKey: string;
  endpoint: string;
  domain: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUsername: string;
  smtpPassword: string;
}

export interface AiConfigView {
  provider: "workers-ai" | "openai" | "anthropic" | "gemini";
  model: string;
  apiKey: string;
  baseUrl: string;
  systemPrompt: string;
}

export interface AiModelView {
  id: string;
  label: string;
  createdAt: string | null;
}

export interface RecoveryMetadataView {
  generatedAt: number | null;
  ip: string;
  count: number;
}

export interface PasskeyView {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  ip: string;
}

export interface UpdateConfigView {
  manifestBaseUrl: string;
  autoMinor: boolean;
  cloudflareAccountId: string;
  cloudflareApiToken: string;
  workerName: string;
}

export interface SecuritySettingsView {
  sessionDays: number;
  canonicalHost: string;
}

export interface AccountView {
  email: string;
  emailVerifiedAt: number | null;
  recoveryEmail: string;
  recoveryEmailVerifiedAt: number | null;
  emailReady: boolean;
  devCodeFallback: boolean;
}

export interface ImageProviderView {
  enabled: boolean;
  apiKey: string;
}

export interface ImageProvidersView {
  unsplash: ImageProviderView;
  pexels: ImageProviderView;
  pixabay: ImageProviderView;
}

export interface SettingsData {
  site: { name: string; tagline: string; description: string; url: string };
  business: BusinessProfile;
  email: EmailConfigView;
  ai: AiConfigView;
  update: UpdateConfigView;
  security: SecuritySettingsView;
  account: AccountView | null;
  appearance: AppearanceData["appearance"];
  tokens: Record<string, string>;
  imageProviders: ImageProvidersView;
  recoveryRemaining: number;
  recoveryMeta: RecoveryMetadataView;
  passkeys: PasskeyView[];
  capabilities: { ai: boolean; email: boolean; marketplace: string };
}

export interface ApiKeyView {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  revoked: boolean;
  createdAt: string | null;
}

export interface ActivityItem {
  id: string;
  actor: string;
  action: string;
  entityType: string;
  entityId: string;
  detail: unknown;
  ip: string;
  createdAt: string;
}

export interface BackupItem {
  id: string;
  kind: string;
  status: string;
  sizeBytes: number;
  createdAt: string;
  metadata: Record<string, unknown>;
}

export interface UpdateHistoryItem {
  id: string;
  fromVersion: string;
  toVersion: string;
  status: string;
  changelog: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface ReleaseManifestView {
  version: string;
  changelog: string;
  worker_url: string;
  assets_manifest_url: string;
  migrations: string[];
  sha256: { worker: string; assets: string };
  min_version: string;
  published_at: string;
}

export interface UpdateCheckView {
  currentVersion: string;
  updateAvailable: boolean;
  updateType: "major" | "minor" | "patch" | "none";
  manifest: ReleaseManifestView;
  manifestUrl?: string;
}

export interface UpdateStatusView {
  currentVersion: string;
  manifestUrl: string;
  autoMinor: boolean;
  cloudflareConfigured: boolean;
  workerName: string;
  history: UpdateHistoryItem[];
}

export interface AiGenerationResult {
  generationId: string;
  kind: string;
  provider: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  result: Record<string, unknown>;
  created: Record<string, unknown> | null;
}

export interface TagDefinition {
  kind: string;
  syntax: string;
  description: string;
  example: string;
  contexts: string[];
}

export interface TagInventory {
  components: Array<{ slug: string; name: string }>;
  galleries: Array<{ slug: string; name: string }>;
  media: Array<{ slug: string; filename: string }>;
  posts: Array<{ slug: string; title: string }>;
  plugins: Array<{ slug: string; name: string; shortcodes: Array<{ name: string; description: string }> }>;
  businessFields: string[];
}

export interface TagsResponse {
  definitions: TagDefinition[];
  inventory: TagInventory;
}

export interface RevisionView {
  id: string;
  title: string;
  html: string;
  css: string;
  revisionNumber: number;
  createdAt: string;
}

export interface AiBuildOptions {
  images: boolean;
  blog: boolean;
  gallery: boolean;
  plugins: boolean;
  applyDesign: boolean;
  fillBusiness: boolean;
  publish: boolean;
  contentMode: "add" | "replace";
  maxPages: number;
}

export interface AiBuildPlanView {
  summary: string;
  site: {
    name: string;
    tagline: string;
    description: string;
    business: Record<string, string>;
    design: Record<string, string>;
  };
  pages: Array<{ slug: string; path: string; title: string; isHome: boolean }>;
  components: Array<{ slug: string; name: string; type: string }>;
  galleries: Array<{ slug: string; name: string }>;
  posts: Array<{ slug: string; title: string; path: string }>;
  plugins: Array<{ slug: string; name: string }>;
  notes: string[];
  counts: {
    pages: number;
    components: number;
    images: number;
    galleries: number;
    posts: number;
    plugins: number;
  };
}

export interface AiBuildSession {
  id: string;
  title: string;
  instruction: string;
  status: string;
  provider: string;
  model: string;
  summary: string;
  options: AiBuildOptions;
  plan: AiBuildPlanView;
  progress: { total: number; complete: number; skipped: number; failed: number };
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AiBuildStep {
  id: string;
  sequence: number;
  kind: string;
  label: string;
  status: string;
  input: Record<string, unknown>;
  output: {
    message?: string;
    notes?: string[];
    skipped?: boolean;
    artifactType?: string;
    artifactId?: string;
    slug?: string;
    title?: string;
    path?: string;
    type?: string;
    shortcodes?: string[];
  };
  artifactType: string;
  artifactId: string;
  error: string;
  tokensIn: number;
  tokensOut: number;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface AiBuildMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  createdAt: string | null;
}

export interface AiBuildDetail {
  session: AiBuildSession;
  steps: AiBuildStep[];
  messages: AiBuildMessage[];
  nextStepId?: string | null;
  done?: boolean;
  error?: string;
}
