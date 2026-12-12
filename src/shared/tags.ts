export type TagKind = "component" | "gallery" | "plugin" | "business" | "media" | "blog-list" | "blog-post";

export interface TagToken {
  readonly raw: string;
  readonly kind: TagKind;
  readonly key: string;
  readonly start: number;
  readonly end: number;
  // Plugin shortcodes may carry `name="value"` attributes after the key, for
  // example `{{plugin:whatsapp-pro/whatsapp-button label="Chat now"}}`.
  readonly attrs?: Readonly<Record<string, string>>;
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
const ATTRIBUTE_PATTERN = /\s*([a-zA-Z][a-zA-Z0-9_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/y;
const MAX_ATTRIBUTES = 20;
const MAX_ATTRIBUTE_LENGTH = 500;

function parseAttributes(source: string, raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let index = 0;
  while (index < source.length) {
    ATTRIBUTE_PATTERN.lastIndex = index;
    const match = ATTRIBUTE_PATTERN.exec(source);
    if (!match || match.index !== index) {
      throw new TagSyntaxError(`Invalid attribute syntax in ${raw}`, raw);
    }
    const name = (match[1] ?? "").toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    if (value.length > MAX_ATTRIBUTE_LENGTH) {
      throw new TagSyntaxError(`Attribute ${name} is too long in ${raw}`, raw);
    }
    attrs[name] = value;
    index = ATTRIBUTE_PATTERN.lastIndex;
    if (Object.keys(attrs).length > MAX_ATTRIBUTES) {
      throw new TagSyntaxError(`Too many attributes in ${raw}`, raw);
    }
  }
  return attrs;
}

function parseBody(body: string, raw: string): { kind: TagKind; key: string; attrs?: Record<string, string> } {
  // Attribute values may contain ":" (a URL, a time, a sentence), so split the
  // tag head from its attributes before looking for the key separator.
  const whitespace = body.search(/\s/);
  const head = whitespace === -1 ? body : body.slice(0, whitespace);
  const attributeSource = whitespace === -1 ? "" : body.slice(whitespace).trim();
  const separator = head.includes(":") ? ":" : head.includes(".") ? "." : "";
  const [rawKind, ...rest] = separator ? head.split(separator) : [head];
  const kind = (rawKind ?? "").trim().toLowerCase();
  const key = rest.join(separator).trim();

  if (kind === "business") {
    if (!key || !SAFE_KEY.test(key)) {
      throw new TagSyntaxError(`Invalid business field in ${raw}`, raw);
    }
    if (attributeSource) throw new TagSyntaxError(`Attributes are only supported on plugin tags: ${raw}`, raw);
    return { kind: "business", key };
  }

  if (!["component", "gallery", "plugin", "media", "blog-list", "blog-post"].includes(kind)) {
    throw new TagSyntaxError(`Unknown tag type in ${raw}`, raw);
  }

  // {{blog-list}} is intentionally keyless: it embeds the most recent posts.
  if (kind === "blog-list" && !key) {
    if (attributeSource) throw new TagSyntaxError(`Attributes are only supported on plugin tags: ${raw}`, raw);
    return { kind: "blog-list", key: "" };
  }

  if (!key || !SAFE_KEY.test(key)) {
    throw new TagSyntaxError(`Invalid tag key in ${raw}`, raw);
  }

  if (kind !== "plugin") {
    if (attributeSource) throw new TagSyntaxError(`Attributes are only supported on plugin tags: ${raw}`, raw);
    return { kind: kind as TagKind, key };
  }

  return attributeSource
    ? { kind: "plugin", key, attrs: parseAttributes(attributeSource, raw) }
    : { kind: "plugin", key };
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
