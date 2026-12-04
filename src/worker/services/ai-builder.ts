import type { Env } from "../env";
import type { AiConfig, PluginManifest } from "../../shared/schemas";
import { AI_BUILD_LIMITS } from "../../shared/constants";
import { BUSINESS_FIELDS, tagCheatSheet, tagSyntaxSummary } from "../../shared/tag-catalog";
import { parseTags, TagSyntaxError } from "../../shared/tags";
import {
  chat,
  extractJson,
  normalizeBlog,
  normalizeComponent,
  normalizePage,
  normalizePlugin,
  slugify,
  type AiChatMessage,
  type BlogDraft,
  type ComponentDraft,
  type PageDraft,
} from "./ai";
import { all } from "../db/client";
import { AppError } from "../lib/response";
import { getBusinessProfile, siteName, siteTagline } from "./settings";
import type { AiBuildOptionsInput } from "../../shared/schemas";

/* ------------------------------- plan types ------------------------------ */

export interface PlanSite {
  name: string;
  tagline: string;
  description: string;
  business: Record<string, string>;
  design: Record<string, string>;
}

export interface PlanComponent {
  slug: string;
  name: string;
  type: ComponentDraft["type"];
  brief: string;
}

export interface PlanMedia {
  slug: string;
  prompt: string;
  alt: string;
  purpose: string;
}

export interface PlanGallery {
  slug: string;
  name: string;
  layout: "grid" | "masonry" | "carousel" | "list";
  description: string;
  mediaSlugs: string[];
}

export interface PlanCategory {
  slug: string;
  name: string;
}

export interface PlanPost {
  slug: string;
  path: string;
  title: string;
  brief: string;
  categorySlug: string;
  tagNames: string[];
  coverMediaSlug: string;
}

export interface PlanPage {
  slug: string;
  path: string;
  title: string;
  brief: string;
  isHome: boolean;
  usesBlogList: boolean;
  usesGallery: boolean;
}

export interface PlanPlugin {
  slug: string;
  name: string;
  brief: string;
  install: boolean;
}

export interface BuildPlan {
  summary: string;
  site: PlanSite;
  components: PlanComponent[];
  media: PlanMedia[];
  galleries: PlanGallery[];
  categories: PlanCategory[];
  posts: PlanPost[];
  pages: PlanPage[];
  plugins: PlanPlugin[];
  /** Human-readable adjustments made to avoid overwriting existing content. */
  notes?: string[];
}

export type BuildStepKind =
  | "business"
  | "design"
  | "category"
  | "component"
  | "media"
  | "gallery"
  | "post"
  | "plugin"
  | "page"
  | "appearance"
  | "publish";

export interface PlannedStep {
  kind: BuildStepKind;
  label: string;
  input: Record<string, unknown>;
}

export interface TagRegistry {
  components: string[];
  media: string[];
  galleries: string[];
  posts: string[];
  pluginShortcodes: string[];
  businessFields: string[];
}

export interface JsonGeneration<T> {
  value: T;
  provider: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
}

/* ------------------------------ normalizing ------------------------------ */

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function stringArray(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean)
    .slice(0, limit);
}

function normalizeSummary(value: unknown, instruction: string): string {
  const summary = text(value).trim();
  return (summary || instruction).slice(0, 600);
}

function normalizeSite(raw: unknown): PlanSite {
  const source = record(raw);
  const businessSource = record(source.business);
  const business: Record<string, string> = {};
  for (const field of BUSINESS_FIELDS) {
    const value = businessSource[field];
    if (typeof value === "string" && value.trim()) business[field] = value.trim().slice(0, 500);
  }
  const designSource = record(source.design);
  const design: Record<string, string> = {};
  for (const key of [
    "primary",
    "primary-dark",
    "slate",
    "muted",
    "surface",
    "background",
    "border",
    "success",
    "danger",
    "font-sans",
    "font-display",
    "radius",
    "container",
  ]) {
    const value = designSource[key];
    if (typeof value === "string" && value.trim()) design[key] = value.trim().slice(0, 500);
  }
  return {
    name: text(source.name).slice(0, 160),
    tagline: text(source.tagline).slice(0, 240),
    description: text(source.description).slice(0, 1000),
    business,
    design,
  };
}

const COMPONENT_TYPES: ComponentDraft["type"][] = [
  "header",
  "footer",
  "sidebar",
  "section",
  "carousel",
  "breadcrumb",
  "cta",
  "custom",
];

function dedupe<T extends { slug: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const output: T[] = [];
  for (const item of items) {
    if (!item.slug || seen.has(item.slug)) continue;
    seen.add(item.slug);
    output.push(item);
  }
  return output;
}

function normalizeComponents(raw: unknown): PlanComponent[] {
  if (!Array.isArray(raw)) return [];
  const components: PlanComponent[] = [];
  for (const value of raw) {
    const source = record(value);
    const name = text(source.name, "Section").slice(0, 160) || "Section";
    const slug = slugify(text(source.slug) || name) || `section-${components.length + 1}`;
    const requestedType = text(source.type, "section");
    const type = (COMPONENT_TYPES as readonly string[]).includes(requestedType)
      ? (requestedType as ComponentDraft["type"])
      : "section";
    components.push({
      slug,
      name,
      type,
      brief: text(source.brief, text(source.description)).slice(0, 1500),
    });
  }
  return dedupe(components).slice(0, AI_BUILD_LIMITS.maxComponents);
}

function normalizeMedia(raw: unknown): PlanMedia[] {
  if (!Array.isArray(raw)) return [];
  const media: PlanMedia[] = [];
  for (const value of raw) {
    const source = record(value);
    const alt = text(source.alt, text(source.altText)).slice(0, 500);
    const prompt = text(source.prompt, alt).slice(0, 2000);
    if (!prompt) continue;
    const slug = slugify(text(source.slug) || alt || prompt.slice(0, 60)) || `image-${media.length + 1}`;
    media.push({
      slug,
      prompt,
      alt: alt || prompt.slice(0, 160),
      purpose: text(source.purpose).slice(0, 80),
    });
  }
  return dedupe(media).slice(0, AI_BUILD_LIMITS.maxMedia);
}

function normalizeGalleries(raw: unknown, mediaSlugs: Set<string>): PlanGallery[] {
  if (!Array.isArray(raw)) return [];
  const galleries: PlanGallery[] = [];
  for (const value of raw) {
    const source = record(value);
    const name = text(source.name, "Gallery").slice(0, 160) || "Gallery";
    const slug = slugify(text(source.slug) || name) || `gallery-${galleries.length + 1}`;
    const layoutRaw = text(source.layout, "grid");
    const layout = (["grid", "masonry", "carousel", "list"] as const).includes(
      layoutRaw as "grid" | "masonry" | "carousel" | "list",
    )
      ? (layoutRaw as PlanGallery["layout"])
      : "grid";
    const requestedMedia = stringArray(source.mediaSlugs ?? source.images, 24)
      .map((item) => slugify(item))
      .filter((item) => mediaSlugs.has(item));
    galleries.push({
      slug,
      name,
      layout,
      description: text(source.description).slice(0, 2000),
      mediaSlugs: requestedMedia,
    });
  }
  return dedupe(galleries).slice(0, AI_BUILD_LIMITS.maxGalleries);
}

function normalizeCategories(raw: unknown): PlanCategory[] {
  if (!Array.isArray(raw)) return [];
  const categories: PlanCategory[] = [];
  for (const value of raw) {
    const source = record(value);
    const name = text(source.name).slice(0, 120);
    if (!name) continue;
    categories.push({ slug: slugify(text(source.slug) || name) || name.toLowerCase(), name });
  }
  return dedupe(categories).slice(0, 10);
}

function normalizePosts(raw: unknown, mediaSlugs: Set<string>): PlanPost[] {
  if (!Array.isArray(raw)) return [];
  const posts: PlanPost[] = [];
  for (const value of raw) {
    const source = record(value);
    const title = text(source.title, "Untitled article").slice(0, 240) || "Untitled article";
    const slug = slugify(text(source.slug) || title) || `article-${posts.length + 1}`;
    let path = text(source.path, `/blog/${slug}`).trim();
    if (!path.startsWith("/")) path = `/${path}`;
    path = `/${path.split("/").filter(Boolean).join("/")}`;
    const cover = slugify(text(source.coverMediaSlug ?? source.cover ?? ""));
    posts.push({
      slug,
      path,
      title,
      brief: text(source.brief, text(source.excerpt)).slice(0, 2000),
      categorySlug: slugify(text(source.categorySlug ?? source.category ?? "")),
      tagNames: stringArray(source.tagNames ?? source.tags, 10),
      coverMediaSlug: cover && mediaSlugs.has(cover) ? cover : "",
    });
  }
  return dedupe(posts).slice(0, AI_BUILD_LIMITS.maxPosts);
}

function normalizePages(raw: unknown, options: AiBuildOptionsInput): PlanPage[] {
  if (!Array.isArray(raw)) return [];
  const pages: PlanPage[] = [];
  for (const value of raw) {
    const source = record(value);
    const title = text(source.title, "Home").slice(0, 240) || "Home";
    const slug = slugify(text(source.slug) || title) || "home";
    let path = text(source.path, "/").trim();
    if (!path.startsWith("/")) path = `/${path}`;
    path = `/${path.split("/").filter(Boolean).join("/")}`;
    pages.push({
      slug,
      path,
      title,
      brief: text(source.brief, text(source.description)).slice(0, 2500),
      isHome: bool(source.isHome, path === "/"),
      usesBlogList: bool(source.usesBlogList, false),
      usesGallery: bool(source.usesGallery, false),
    });
  }
  const deduped = dedupe(pages).slice(0, options.maxPages);
  if (!deduped.length) {
    deduped.push({
      slug: "home",
      path: "/",
      title: "Home",
      brief: "A complete, welcoming home page that introduces the business and its main offerings.",
      isHome: true,
      usesBlogList: options.blog,
      usesGallery: options.gallery,
    });
  }
  if (!deduped.some((page) => page.isHome)) deduped[0]!.isHome = true;
  return deduped;
}

function normalizePlugins(raw: unknown): PlanPlugin[] {
  if (!Array.isArray(raw)) return [];
  const plugins: PlanPlugin[] = [];
  for (const value of raw) {
    const source = record(value);
    const name = text(source.name, "Plugin").slice(0, 160) || "Plugin";
    const slug = slugify(text(source.slug) || name) || `plugin-${plugins.length + 1}`;
    plugins.push({
      slug,
      name,
      brief: text(source.brief, text(source.description)).slice(0, 2000),
      install: bool(source.install, true),
    });
  }
  return dedupe(plugins).slice(0, AI_BUILD_LIMITS.maxPlugins);
}

function ensureComponent(
  components: PlanComponent[],
  type: "header" | "footer",
  slug: string,
  name: string,
): PlanComponent[] {
  if (components.some((component) => component.type === type)) return components;
  return [{ slug, name, type, brief: `A polished, responsive ${type} shared by every page.` }, ...components];
}

/** Normalize an architect response into a bounded, dependency-safe plan. */
export function normalizeBuildPlan(raw: unknown, instruction: string, options: AiBuildOptionsInput): BuildPlan {
  const source = record(raw);
  const site = normalizeSite(source.site);
  let components = normalizeComponents(source.components);
  components = ensureComponent(components, "header", "main-header", "Header");
  components = ensureComponent(components, "footer", "main-footer", "Footer");
  components = components.slice(0, AI_BUILD_LIMITS.maxComponents);

  const media = options.images ? normalizeMedia(source.media) : [];
  const mediaSlugs = new Set(media.map((item) => item.slug));
  const galleries = options.gallery ? normalizeGalleries(source.galleries, mediaSlugs) : [];
  const categories = normalizeCategories(source.categories);
  const posts = options.blog ? normalizePosts(source.posts, mediaSlugs) : [];
  let pages = normalizePages(source.pages, options);
  if (!options.gallery) pages = pages.map((page) => ({ ...page, usesGallery: false }));
  if (!options.blog) pages = pages.map((page) => ({ ...page, usesBlogList: false }));
  const plugins = options.plugins ? normalizePlugins(source.plugins) : [];

  return {
    summary: normalizeSummary(source.summary, instruction),
    site,
    components,
    media,
    galleries,
    categories,
    posts,
    pages,
    plugins,
  };
}

/** Build the ordered execution plan. Pages come last so every tag resolves. */
export function deriveBuildSteps(plan: BuildPlan, options: AiBuildOptionsInput): PlannedStep[] {
  const steps: PlannedStep[] = [];
  if (options.fillBusiness) {
    steps.push({
      kind: "business",
      label: "Business profile",
      input: { business: plan.site.business },
    });
  }
  if (options.applyDesign) {
    steps.push({
      kind: "design",
      label: "Brand & design tokens",
      input: { design: plan.site.design, site: { name: plan.site.name, tagline: plan.site.tagline, description: plan.site.description } },
    });
  }
  for (const category of plan.categories) {
    steps.push({ kind: "category", label: `Category: ${category.name}`, input: { ...category } });
  }
  for (const component of plan.components) {
    steps.push({ kind: "component", label: `Component: ${component.name}`, input: { ...component } });
  }
  for (const media of plan.media) {
    steps.push({ kind: "media", label: `Image: ${media.alt || media.slug}`, input: { ...media } });
  }
  for (const gallery of plan.galleries) {
    steps.push({ kind: "gallery", label: `Gallery: ${gallery.name}`, input: { ...gallery } });
  }
  for (const post of plan.posts) {
    steps.push({ kind: "post", label: `Article: ${post.title}`, input: { ...post } });
  }
  for (const plugin of plan.plugins) {
    steps.push({ kind: "plugin", label: `Plugin: ${plugin.name}`, input: { ...plugin } });
  }
  for (const page of plan.pages) {
    steps.push({ kind: "page", label: `Page: ${page.title}`, input: { ...page } });
  }
  steps.push({ kind: "appearance", label: "Apply header & footer", input: {} });
  if (options.publish) {
    steps.push({ kind: "publish", label: "Publish site", input: {} });
  }
  return steps.slice(0, AI_BUILD_LIMITS.maxSteps);
}

/* ------------------------------ tag checking ----------------------------- */

/** Return human-readable dependency problems for an HTML fragment. */
export function validateTagDependencies(html: string, registry: TagRegistry): string[] {
  let tags;
  try {
    tags = parseTags(html);
  } catch (error) {
    return [error instanceof TagSyntaxError ? error.message : String(error)];
  }
  const components = new Set(registry.components);
  const media = new Set(registry.media);
  const galleries = new Set(registry.galleries);
  const posts = new Set(registry.posts);
  const business = new Set(registry.businessFields);
  const pluginKeys = new Set(registry.pluginShortcodes);
  const pluginSlugs = new Set(registry.pluginShortcodes.map((key) => key.split("/")[0] ?? key));
  const problems: string[] = [];
  for (const tag of tags) {
    switch (tag.kind) {
      case "component":
        if (!components.has(tag.key)) problems.push(`unknown component "${tag.key}"`);
        break;
      case "media":
        if (!media.has(tag.key)) problems.push(`unknown media "${tag.key}"`);
        break;
      case "gallery":
        if (!galleries.has(tag.key)) problems.push(`unknown gallery "${tag.key}"`);
        break;
      case "blog-post":
        if (!posts.has(tag.key)) problems.push(`unknown blog post "${tag.key}"`);
        break;
      case "plugin":
        if (!pluginKeys.has(tag.key) && !pluginSlugs.has(tag.key.split("/")[0] ?? tag.key)) {
          problems.push(`unknown plugin shortcode "${tag.key}"`);
        }
        break;
      case "business":
        if (!business.has(tag.key) && !business.has(tag.key.split(".")[0] ?? tag.key)) {
          problems.push(`unknown business field "${tag.key}"`);
        }
        break;
      case "blog-list":
        break;
    }
  }
  return [...new Set(problems)];
}

export function registryForPlan(plan: BuildPlan, existing?: Partial<TagRegistry>): TagRegistry {
  return {
    components: [...new Set([...(existing?.components ?? []), ...plan.components.map((item) => item.slug)])],
    media: [...new Set([...(existing?.media ?? []), ...plan.media.map((item) => item.slug)])],
    galleries: [...new Set([...(existing?.galleries ?? []), ...plan.galleries.map((item) => item.slug)])],
    posts: [...new Set([...(existing?.posts ?? []), ...plan.posts.map((item) => item.slug)])],
    pluginShortcodes: [...new Set([...(existing?.pluginShortcodes ?? []), ...plan.plugins.map((item) => item.slug)])],
    businessFields: [...new Set([...(existing?.businessFields ?? BUSINESS_FIELDS), "socials", "products"])],
  };
}

export function planCounts(plan: BuildPlan): {
  pages: number;
  components: number;
  images: number;
  galleries: number;
  posts: number;
  plugins: number;
} {
  return {
    pages: plan.pages.length,
    components: plan.components.length,
    images: plan.media.length,
    galleries: plan.galleries.length,
    posts: plan.posts.length,
    plugins: plan.plugins.length,
  };
}

/* --------------------------- prompt construction -------------------------- */

export interface PlanningContext {
  siteName: string;
  siteTagline: string;
  business: Record<string, unknown>;
  existingPages: Array<{ slug: string; path: string; title: string }>;
  existingComponents: Array<{ slug: string; name: string; type: string }>;
  existingGalleries: Array<{ slug: string; name: string }>;
  existingMedia: Array<{ slug: string; altText: string }>;
  existingPosts: Array<{ slug: string; title: string }>;
  existingPlugins: Array<{ slug: string; name: string }>;
}

export async function loadPlanningContext(env: Env): Promise<PlanningContext> {
  const [pages, components, galleries, media, posts, plugins, name, tagline, business] = await Promise.all([
    all<{ slug: string; path: string; title: string }>(env.DB, "SELECT slug, path, title FROM pages ORDER BY path LIMIT 100"),
    all<{ slug: string; name: string; type: string }>(env.DB, "SELECT slug, name, type FROM components ORDER BY name LIMIT 100"),
    all<{ slug: string; name: string }>(env.DB, "SELECT slug, name FROM galleries ORDER BY name LIMIT 50"),
    all<{ slug: string; alt_text: string }>(env.DB, "SELECT slug, alt_text FROM media ORDER BY created_at DESC LIMIT 100"),
    all<{ slug: string; title: string }>(env.DB, "SELECT slug, title FROM blog_posts ORDER BY updated_at DESC LIMIT 100"),
    all<{ slug: string; name: string }>(env.DB, "SELECT slug, name FROM plugins ORDER BY installed_at LIMIT 50"),
    siteName(env),
    siteTagline(env),
    getBusinessProfile(env),
  ]);
  return {
    siteName: name,
    siteTagline: tagline,
    business: business as unknown as Record<string, unknown>,
    existingPages: pages,
    existingComponents: components,
    existingGalleries: galleries,
    existingMedia: media.map((item) => ({ slug: item.slug, altText: item.alt_text })),
    existingPosts: posts,
    existingPlugins: plugins,
  };
}

function planSchemaExample(): string {
  return `{
  "summary": "One sentence describing the site.",
  "site": {
    "name": "Brand name",
    "tagline": "Short tagline",
    "description": "Meta description under 160 characters",
    "business": {"businessType":"", "businessName":"", "tagline":"", "email":"", "phone":"", "address":"", "city":"", "state":"", "country":"", "workingHours":""},
    "design": {"primary":"#4F46E5", "slate":"#0F172A", "background":"#F8FAFC", "surface":"#FFFFFF", "muted":"#64748B", "border":"#E2E8F0", "font-sans":"Inter, sans-serif", "font-display":"Inter, sans-serif", "radius":"0.75rem", "container":"1200px"}
  },
  "components": [{"slug":"main-header","name":"Header","type":"header","brief":"..."}, {"slug":"main-footer","name":"Footer","type":"footer","brief":"..."}],
  "media": [{"slug":"hero-image","prompt":"Detailed image generation prompt","alt":"Concise alt text","purpose":"hero"}],
  "galleries": [{"slug":"work","name":"Selected work","layout":"grid","description":"...","mediaSlugs":["hero-image"]}],
  "categories": [{"slug":"guides","name":"Guides"}],
  "posts": [{"slug":"first-article","path":"/blog/first-article","title":"Article title","brief":"What the article covers","categorySlug":"guides","tagNames":["Design"],"coverMediaSlug":"hero-image"}],
  "pages": [{"slug":"home","path":"/","title":"Home","brief":"Sections and content to include","isHome":true,"usesBlogList":false,"usesGallery":true}, {"slug":"about","path":"/about","title":"About","brief":"...","isHome":false,"usesBlogList":false,"usesGallery":false}],
  "plugins": [{"slug":"contact-form","name":"Contact form","brief":"...","install":true}]
}`;
}

export function architectMessages(
  instruction: string,
  options: AiBuildOptionsInput,
  context: PlanningContext,
): AiChatMessage[] {
  const existing = {
    pages: context.existingPages,
    components: context.existingComponents,
    galleries: context.existingGalleries,
    media: context.existingMedia.slice(0, 40),
    posts: context.existingPosts,
    plugins: context.existingPlugins,
  };
  const system = [
    "You are CFPress Architect, a senior web designer and information architect.",
    "Plan a complete, coherent, production-quality website. Reply with ONE JSON object only, no prose.",
    "This is a PLAN only. Do not write HTML, CSS, or article bodies; each artifact is generated later by another step.",
    planSchemaExample(),
    "Planning rules:",
    "- The plan MUST include a home page with path \"/\" and isHome true.",
    "- Always include a header component and a footer component as shared components.",
    "- Page briefs must describe concrete sections, copy angle, and calls to action.",
    "- Include 2-6 pages unless the request implies more. Every page needs a unique path using lowercase letters, numbers, and hyphens.",
    "- Only include images when visuals improve the site. Every image needs a specific generation prompt.",
    "- Galleries may only reference media slugs declared in this plan.",
    "- Only include blog posts when the request asks for a blog/journal/articles/publication, OR options.blog is true and the site benefits from it.",
    "- Only include plugins when the instruction explicitly asks for a plugin, form, or interactive feature that needs one.",
    "- Do NOT repeat existing page paths or component slugs. New content is added alongside existing content; nothing is overwritten.",
    `- Limits: ${AI_BUILD_LIMITS.maxPages} pages, ${AI_BUILD_LIMITS.maxComponents} components, ${AI_BUILD_LIMITS.maxMedia} images, ${AI_BUILD_LIMITS.maxGalleries} galleries, ${AI_BUILD_LIMITS.maxPosts} posts, ${AI_BUILD_LIMITS.maxPlugins} plugins.`,
    "- Never invent real business facts. Leave phone, email, and address empty unless the instruction provides them.",
    "Tag syntax available to later steps:",
    tagSyntaxSummary(),
    "Existing site inventory (avoid duplicates):",
    JSON.stringify(existing),
  ].join("\n\n");

  const user = [
    `Website request:\n${instruction}`,
    `Build options:\n${JSON.stringify(options)}`,
    "Return the plan JSON now.",
  ].join("\n\n");

  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export interface BuilderStepContext {
  plan: BuildPlan;
  registry: TagRegistry;
}

function navLinks(plan: BuildPlan): string {
  return plan.pages.map((page) => `${page.title} (${page.path})`).join(", ");
}

export function componentMessages(
  step: Record<string, unknown>,
  context: BuilderStepContext,
): AiChatMessage[] {
  const type = text(step.type, "section");
  const system = [
    "You generate ONE reusable CFPress component as JSON.",
    'Shape: {"name":"...","slug":"lowercase-hyphen-slug","type":"header|footer|sidebar|section|carousel|breadcrumb|cta|custom","description":"...","html":"...","css":"..."}',
    "Rules:",
    "- HTML is a self-contained fragment. Use semantic HTML and Tailwind-compatible utility classes.",
    "- No <script>, <style>, <html>, <head>, or <body>. No event attributes.",
    "- Use {{business.field}} for contact/brand details instead of hard-coding them.",
    type === "header" || type === "footer"
      ? `- This component is the site ${type}. Include navigation links to these pages: ${navLinks(context.plan)}.`
      : "- Keep the component focused and reusable across pages.",
    "- Do not include unresolved design/appearance/site tokens; use var(--cf-primary), var(--cf-surface), etc.",
    "Available tags for this build:",
    tagCheatSheet(context.registry),
  ].join("\n\n");
  const user = [
    `Create the ${type} component "${text(step.name, text(step.slug))}".`,
    `Slug: ${text(step.slug)}`,
    `Brief: ${text(step.brief)}`,
    `Site: ${context.plan.site.name} — ${context.plan.site.tagline}`,
    "Return the component JSON now.",
  ].join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export function pageMessages(step: Record<string, unknown>, context: BuilderStepContext): AiChatMessage[] {
  const page = context.plan.pages.find((item) => item.slug === step.slug) ?? null;
  const system = [
    "You generate ONE complete CFPress page as JSON.",
    'Shape: {"title":"...","slug":"lowercase-hyphen-slug","path":"/lowercase-path","excerpt":"...","seoTitle":"...","seoDescription":"...","html":"...","css":"..."}',
    "Rules:",
    "- Write rich, specific, on-brand copy. Never use lorem ipsum or placeholder text.",
    "- Do NOT include header or footer markup; CFPress injects the site header and footer automatically.",
    "- Build the page body from sections. Use the shared components below where they fit.",
    "- Use {{media:slug}} for images and {{gallery:slug}} where a gallery fits.",
    page?.usesBlogList ? "- Include exactly one {{blog-list}} in a sensible section. Do not add fallback or 'no posts' markup." : "",
    page?.usesGallery ? "- Include at least one {{gallery:slug}} referencing an available gallery." : "",
    "- Use {{business.field}} for contact and brand details.",
    "- No <script>, <style>, <html>, <head>, or <body>. No event attributes.",
    "- Use Tailwind-compatible utility classes and CSS variables such as var(--cf-primary).",
    "- Never invent slugs. Only use the values listed below.",
    "Available tags for this build:",
    tagCheatSheet(context.registry),
  ]
    .filter(Boolean)
    .join("\n\n");
  const user = [
    `Create the page "${text(step.title)}" at ${text(step.path)}.`,
    `Slug: ${text(step.slug)}`,
    `Brief: ${text(step.brief)}`,
    `Site: ${context.plan.site.name} — ${context.plan.site.tagline}`,
    `Other pages: ${navLinks(context.plan)}`,
    "Return the page JSON now.",
  ].join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export function postMessages(step: Record<string, unknown>, context: BuilderStepContext): AiChatMessage[] {
  const system = [
    "You generate ONE blog article as JSON.",
    'Shape: {"title":"...","slug":"lowercase-hyphen-slug","path":"/blog/lowercase-slug","excerpt":"...","seoTitle":"...","seoDescription":"...","html":"...","css":"..."}',
    "Rules:",
    "- Write a complete, genuinely useful article with a strong introduction, several headed sections, and a conclusion.",
    "- 600-1200 words of substantive copy. Never use lorem ipsum.",
    "- Semantic HTML with Tailwind-compatible utility classes. No <script>, <style>, or event attributes.",
    "- Use {{media:slug}} for images if an image is available.",
    "Available tags for this build:",
    tagCheatSheet(context.registry),
  ].join("\n\n");
  const user = [
    `Write the article "${text(step.title)}" at ${text(step.path)}.`,
    `Slug: ${text(step.slug)}`,
    `Brief: ${text(step.brief)}`,
    `Site: ${context.plan.site.name} — ${context.plan.site.tagline}`,
    "Return the article JSON now.",
  ].join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export function pluginMessages(step: Record<string, unknown>): AiChatMessage[] {
  const system = [
    "You generate ONE valid CFPress plugin manifest as JSON.",
    "Shape: {\"slug\":\"lowercase-hyphen-slug\",\"name\":\"...\",\"version\":\"1.0.0\",\"author\":\"CFPress AI\",\"description\":\"...\",\"icon\":\"puzzle\",\"sidebarMenu\":[],\"schemaSql\":\"\",\"endpoints\":[],\"shortcodes\":[],\"adminView\":{\"type\":\"none\"},\"aiInstructions\":\"\",\"settings\":{}}",
    "Rules:",
    "- Any SQL table or index must start with plg_<slug_with_underscores>_ and use only CREATE TABLE IF NOT EXISTS, CREATE INDEX IF NOT EXISTS, or ALTER TABLE ... ADD COLUMN.",
    "- Endpoints use declarative handlers only: d1, kv, email, webhook, turnstile, response.",
    "- Prefer one shortcode with self-contained HTML/CSS and a small schema. Never reference tables outside the plugin prefix.",
    "- Do not include <script> in shortcode HTML.",
  ].join("\n\n");
  const user = [
    `Create the plugin "${text(step.name)}" (slug ${text(step.slug)}).`,
    `Brief: ${text(step.brief)}`,
    "Return the plugin manifest JSON now.",
  ].join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export function imagePrompt(step: Record<string, unknown>): string {
  return [
    text(step.prompt, text(step.alt)),
    "High quality, professional website photography, natural lighting, sharp focus, no text, no watermark, no logo.",
  ]
    .filter(Boolean)
    .join(". ");
}

/* --------------------------- JSON call + repair --------------------------- */

async function requestJson<T>(
  env: Env,
  config: AiConfig,
  messages: AiChatMessage[],
  validate: (raw: unknown) => T,
  options: { maxTokens?: number; temperature?: number; label: string },
): Promise<JsonGeneration<T>> {
  const first = await chat(env, config, messages, {
    maxTokens: options.maxTokens ?? 4096,
    temperature: options.temperature ?? 0.55,
  });
  let firstError = "";
  const parsedFirst = extractJson(first.text);
  if (parsedFirst !== null) {
    try {
      return {
        value: validate(parsedFirst),
        provider: first.provider,
        model: first.model,
        tokensIn: first.tokensIn,
        tokensOut: first.tokensOut,
      };
    } catch (error) {
      firstError = error instanceof Error ? error.message : String(error);
    }
  } else {
    firstError = "The response did not contain a valid JSON object";
  }

  const repairMessages: AiChatMessage[] = [
    ...messages,
    { role: "assistant", content: first.text.slice(0, 12_000) },
    {
      role: "user",
      content: `Your previous ${options.label} output was rejected: ${firstError}. Reply again with ONLY a corrected JSON object that follows the required shape exactly.`,
    },
  ];
  const second = await chat(env, config, repairMessages, {
    maxTokens: options.maxTokens ?? 4096,
    temperature: 0.2,
  });
  const parsedSecond = extractJson(second.text);
  if (parsedSecond === null) {
    throw new AppError(502, "ai_invalid_json", `The AI did not return valid ${options.label} JSON after a retry`);
  }
  try {
    return {
      value: validate(parsedSecond),
      provider: second.provider,
      model: second.model,
      tokensIn: first.tokensIn + second.tokensIn,
      tokensOut: first.tokensOut + second.tokensOut,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new AppError(422, "ai_invalid_output", `The AI could not produce a valid ${options.label}: ${message}`);
  }
}

export async function createBuildPlan(
  env: Env,
  config: AiConfig,
  instruction: string,
  options: AiBuildOptionsInput,
  context: PlanningContext,
): Promise<JsonGeneration<BuildPlan>> {
  return requestJson(env, config, architectMessages(instruction, options, context), (raw) => normalizeBuildPlan(raw, instruction, options), {
    maxTokens: 3600,
    temperature: 0.5,
    label: "site plan",
  });
}

export async function generateComponent(
  env: Env,
  config: AiConfig,
  step: Record<string, unknown>,
  context: BuilderStepContext,
): Promise<JsonGeneration<ComponentDraft>> {
  return requestJson(
    env,
    config,
    componentMessages(step, context),
    (raw) => {
      const draft = normalizeComponent(raw);
      const problems = validateTagDependencies(draft.html, context.registry);
      if (problems.length) throw new Error(problems.join("; "));
      return draft;
    },
    { label: "component", temperature: 0.55 },
  );
}

export async function generatePage(
  env: Env,
  config: AiConfig,
  step: Record<string, unknown>,
  context: BuilderStepContext,
): Promise<JsonGeneration<PageDraft>> {
  return requestJson(
    env,
    config,
    pageMessages(step, context),
    (raw) => {
      const draft = normalizePage(raw);
      const problems = validateTagDependencies(draft.html, context.registry);
      if (problems.length) throw new Error(problems.join("; "));
      return draft;
    },
    { label: "page", maxTokens: 8192, temperature: 0.6 },
  );
}

export async function generatePost(
  env: Env,
  config: AiConfig,
  step: Record<string, unknown>,
  context: BuilderStepContext,
): Promise<JsonGeneration<BlogDraft>> {
  return requestJson(
    env,
    config,
    postMessages(step, context),
    (raw) => {
      const draft = normalizeBlog(raw);
      const problems = validateTagDependencies(draft.html, context.registry);
      if (problems.length) throw new Error(problems.join("; "));
      return draft;
    },
    { label: "article", maxTokens: 8192, temperature: 0.65 },
  );
}

export async function generatePlugin(
  env: Env,
  config: AiConfig,
  step: Record<string, unknown>,
): Promise<JsonGeneration<PluginManifest>> {
  const expectedSlug = slugify(text(step.slug));
  return requestJson(
    env,
    config,
    pluginMessages(step),
    (raw) => {
      const manifest = normalizePlugin(raw, text(step.brief));
      if (expectedSlug && manifest.slug !== expectedSlug) {
        throw new Error(`plugin slug must be "${expectedSlug}"`);
      }
      return manifest;
    },
    {
      label: "plugin",
      maxTokens: 4096,
      temperature: 0.4,
    },
  );
}
