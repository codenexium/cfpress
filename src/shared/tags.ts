export type TagKind = "component" | "gallery" | "plugin" | "business" | "media" | "blog-list" | "blog-post";

export interface TagToken {
  readonly raw: string;
  readonly kind: TagKind;
  readonly key: string;
  readonly start: number;
  readonly end: number;
}

export class TagSyntaxError extends Error {
  readonly tag: string;

  constructor(message: string, tag: string) {
    super(message);
    this.name = "TagSyntaxError";
    this.tag = tag;
  }
}

const TAG_PATTERN = /\{\{\s*([^{}]+?)\s*\}\}/g;
const SAFE_KEY = /^[a-zA-Z0-9][a-zA-Z0-9._/:-]*$/;

function parseBody(body: string, raw: string): { kind: TagKind; key: string } {
  const separator = body.includes(":") ? ":" : body.includes(".") ? "." : "";
  const [rawKind, ...rest] = separator ? body.split(separator) : [body];
  const kind = (rawKind ?? "").trim().toLowerCase();
  const key = rest.join(separator).trim();

  if (kind === "business") {
    if (!key || !SAFE_KEY.test(key)) {
      throw new TagSyntaxError(`Invalid business field in ${raw}`, raw);
    }
    return { kind: "business", key };
  }

  if (!["component", "gallery", "plugin", "media", "blog-list", "blog-post"].includes(kind)) {
    throw new TagSyntaxError(`Unknown tag type in ${raw}`, raw);
  }

  // {{blog-list}} is intentionally keyless: it embeds the most recent posts.
  if (kind === "blog-list" && !key) {
    return { kind: "blog-list", key: "" };
  }

  if (!key || !SAFE_KEY.test(key)) {
    throw new TagSyntaxError(`Invalid tag key in ${raw}`, raw);
  }

  return { kind: kind as TagKind, key };
}

/** Parses the CFPress mustache tag grammar. Throws on malformed tags. */
export function parseTags(source: string): TagToken[] {
  const tags: TagToken[] = [];
  for (const match of source.matchAll(TAG_PATTERN)) {
    const raw = match[0];
    const body = (match[1] ?? "").trim();
    const start = match.index ?? 0;
    if (!body || body.startsWith("!")) continue;
    const parsed = parseBody(body, raw);
    tags.push({ ...parsed, raw, start, end: start + raw.length });
  }

  const malformed = source.match(/\{\{(?!\{)[^{}]*$/);
  if (malformed) {
    throw new TagSyntaxError(`Unclosed tag near ${malformed[0].slice(0, 80)}`, malformed[0]);
  }

  return tags;
}

export interface TagDependencies {
  component: string[];
  gallery: string[];
  plugin: string[];
  media: string[];
  business: string[];
  "blog-list": string[];
  "blog-post": string[];
}

export function collectTagDependencies(source: string): TagDependencies {
  const dependencies: TagDependencies = {
    component: [],
    gallery: [],
    plugin: [],
    media: [],
    business: [],
    "blog-list": [],
    "blog-post": [],
  };

  for (const tag of parseTags(source)) {
    if (!tag.key) continue;
    const list = dependencies[tag.kind];
    if (!list.includes(tag.key)) list.push(tag.key);
  }

  return dependencies;
}

export function formatTag(kind: TagKind, key: string): string {
  return kind === "blog-list" && !key ? "{{blog-list}}" : `{{${kind}:${key}}}`;
}
