export interface ApiSuccess<T> {
  ok: true;
  data: T;
  requestId: string;
}

export interface ApiFailure {
  ok: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
  requestId: string;
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

export interface Paginated<T> {
  items: T[];
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

export interface UserRow {
  id: string;
  email: string;
  recovery_email: string;
  email_verified_at: number | null;
  recovery_email_verified_at: number | null;
  name: string;
  role: "owner" | "admin";
  status: "active" | "disabled";
  avatar_url: string;
  created_at: number;
  updated_at: number;
  last_login_at: number | null;
}

export interface PageRow {
  id: string;
  slug: string;
  path: string;
  title: string;
  html: string;
  css: string;
  excerpt: string;
  seo_title: string;
  seo_description: string;
  og_image: string;
  status: "draft" | "published";
  template: string;
  include_header: number;
  include_footer: number;
  allow_scripts: number;
  published_version: number;
  published_at: number | null;
  created_by: string | null;
  created_at: number;
  updated_at: number;
}

export interface ComponentRow {
  id: string;
  slug: string;
  name: string;
  type: string;
  description: string;
  html: string;
  css: string;
  include_in_ai: number;
  created_by: string | null;
  created_at: number;
  updated_at: number;
}

export interface BlogPostRow {
  id: string;
  slug: string;
  path: string;
  title: string;
  excerpt: string;
  html: string;
  css: string;
  cover_media_id: string | null;
  category_id: string | null;
  author_id: string | null;
  status: "draft" | "published";
  seo_title: string;
  seo_description: string;
  allow_scripts: number;
  include_header: number;
  include_footer: number;
  published_version: number;
  published_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface MediaRow {
  id: string;
  slug: string;
  filename: string;
  mime_type: string;
  width: number;
  height: number;
  size_bytes: number;
  alt_text: string;
  ai_description: string;
  kv_key: string;
  thumbnail_kv_key: string;
  uploaded_by: string | null;
  created_at: number;
  updated_at: number;
}

export interface GalleryRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  layout: string;
  settings: string;
  created_at: number;
  updated_at: number;
}

export interface GalleryItemRow {
  id: string;
  gallery_id: string;
  media_id: string;
  caption: string;
  sort_order: number;
  created_at: number;
}

export interface PluginRow {
  id: string;
  slug: string;
  name: string;
  version: string;
  author: string;
  description: string;
  manifest_json: string;
  status: "active" | "disabled";
  license_status: string;
  license_checked_at: number | null;
  installed_at: number;
  updated_at: number;
}

export interface ApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  scopes: string;
  last_used_at: number | null;
  revoked_at: number | null;
  created_at: number;
}

export interface ActivityRow {
  id: string;
  actor_id: string | null;
  actor_email: string;
  action: string;
  entity_type: string;
  entity_id: string;
  detail: string;
  ip: string;
  created_at: number;
}

export interface SessionData {
  id: string;
  userId: string;
  email: string;
  role: "owner" | "admin";
  csrf: string;
  createdAt: number;
  expiresAt: number;
  userAgent: string;
  ip: string;
  /** Last successful step-up re-authentication for sensitive owner actions. */
  elevatedAt?: number;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: "owner" | "admin";
}

export interface RenderedPage {
  html: string;
  css: string;
  contentHash: string;
}
