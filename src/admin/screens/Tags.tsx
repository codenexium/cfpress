import { useMemo, useState, type CSSProperties } from "react";
import { Check, Copy, RefreshCw } from "lucide-react";
import { api, errorMessage } from "../api";
import type { TagDefinition, TagsResponse } from "../types";
import { useAsync } from "../hooks";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  PageHeader,
  Spinner,
  TextInput,
  useToast,
} from "../ui";

interface TagEntry {
  kind: string;
  tag: string;
  label: string;
}

const KIND_LABELS: Record<string, string> = {
  component: "Components",
  gallery: "Galleries",
  media: "Media",
  business: "Business fields",
  plugin: "Plugin shortcodes",
  "blog-list": "Blog list",
  "blog-post": "Blog posts",
};

const KIND_ORDER = ["component", "gallery", "media", "blog-list", "blog-post", "plugin", "business"];

const codeStyle: CSSProperties = {
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  fontSize: "0.82rem",
};

function buildEntries(data: TagsResponse): TagEntry[] {
  const inventory = data?.inventory;
  if (!inventory) return [];
  const entries: TagEntry[] = [];
  for (const item of inventory.components) {
    entries.push({ kind: "component", tag: `{{component:${item.slug}}}`, label: item.name || item.slug });
  }
  for (const item of inventory.galleries) {
    entries.push({ kind: "gallery", tag: `{{gallery:${item.slug}}}`, label: item.name || item.slug });
  }
  for (const item of inventory.media) {
    entries.push({ kind: "media", tag: `{{media:${item.slug}}}`, label: item.filename || item.slug });
  }
  for (const item of inventory.posts) {
    entries.push({ kind: "blog-post", tag: `{{blog-post:${item.slug}}}`, label: item.title || item.slug });
  }
  for (const plugin of inventory.plugins) {
    for (const shortcode of plugin.shortcodes) {
      entries.push({
        kind: "plugin",
        tag: `{{plugin:${shortcode.name}}}`,
        label: shortcode.description ? `${plugin.name} · ${shortcode.description}` : plugin.name,
      });
    }
  }
  for (const field of inventory.businessFields) {
    entries.push({ kind: "business", tag: `{{business.${field}}}`, label: field });
  }
  entries.push({ kind: "blog-list", tag: "{{blog-list}}", label: "Recent published posts" });
  return entries;
}

export function TagsScreen() {
  const { notify } = useToast();
  const data = useAsync(() => api<TagsResponse>("/api/admin/tag-reference"));
  const [query, setQuery] = useState("");

  const entries = useMemo(() => (data.data ? buildEntries(data.data) : []), [data.data]);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term
      ? entries.filter(
          (entry) =>
            entry.tag.toLowerCase().includes(term) || entry.label.toLowerCase().includes(term),
        )
      : entries;
  }, [entries, query]);

  const grouped = useMemo(() => {
    const groups = new Map<string, TagEntry[]>();
    for (const entry of filtered) {
      const list = groups.get(entry.kind) ?? [];
      list.push(entry);
      groups.set(entry.kind, list);
    }
    return [...groups.entries()].sort((a, b) => {
      const ai = KIND_ORDER.indexOf(a[0]);
      const bi = KIND_ORDER.indexOf(b[0]);
      return (ai === -1 ? KIND_ORDER.length : ai) - (bi === -1 ? KIND_ORDER.length : bi);
    });
  }, [filtered]);

  async function copy(value: string) {
    if (!navigator.clipboard) {
      notify("Clipboard is not available in this browser", "warning");
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      notify(`Copied ${value}`, "success");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  return (
    <>
      <PageHeader
        title="Tags"
        subtitle="Reference for every CFPress tag, plus the exact tags that exist on this site."
        actions={
          <Button icon={<RefreshCw size={14} />} onClick={data.reload}>
            Refresh
          </Button>
        }
      />

      {data.loading && !data.data ? <Spinner label="Loading tags" /> : null}
      {data.error ? <ErrorState message={data.error} onRetry={data.reload} /> : null}

      {data.data ? (
        <>
          <Card title="Tag reference" description="Copy a tag into a page, post, or component.">
            <div
              style={{
                display: "grid",
                gap: "0.9rem",
                gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))",
              }}
            >
              {data.data.definitions.map((definition) => (
                <TagDefinitionCard key={definition.kind} definition={definition} onCopy={copy} />
              ))}
            </div>
          </Card>

          <Card
            title="Available tags on this site"
            description="These values exist right now. Copy a tag, then paste it into your content."
          >
            <div className="toolbar">
              <TextInput
                className="search"
                placeholder="Filter tags…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            {grouped.length === 0 ? (
              <EmptyState
                title={query ? "No matching tags" : "No tags yet"}
                description={
                  query
                    ? "Try a different search term."
                    : "Add components, galleries, media, or published posts to see their tags here."
                }
              />
            ) : (
              <div className="stack">
                {grouped.map(([kind, list]) => (
                  <div key={kind} className="stack">
                    <div className="row">
                      <strong>{KIND_LABELS[kind] ?? kind}</strong>
                      <Badge>{list.length}</Badge>
                    </div>
                    {list.map((entry) => (
                      <CopyRow
                        key={`${entry.kind}:${entry.tag}`}
                        tag={entry.tag}
                        label={entry.label}
                        onCopy={copy}
                      />
                    ))}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </>
      ) : null}
    </>
  );
}

function TagDefinitionCard({
  definition,
  onCopy,
}: {
  definition: TagDefinition;
  onCopy: (value: string) => void;
}) {
  return (
    <div
      style={{
        border: "1px solid var(--border)",
        borderRadius: 10,
        padding: "0.85rem",
        display: "grid",
        gap: "0.45rem",
        alignContent: "start",
      }}
    >
      <div className="row" style={{ justifyContent: "space-between" }}>
        <strong>{KIND_LABELS[definition.kind] ?? definition.kind}</strong>
        <Badge tone="info">{definition.kind}</Badge>
      </div>
      <code style={codeStyle}>{definition.syntax}</code>
      <span className="small muted">{definition.description}</span>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <span className="small muted">
          e.g. <code>{definition.example}</code>
        </span>
        <Button
          variant="secondary"
          icon={<Copy size={13} />}
          onClick={() => onCopy(definition.example)}
        >
          Copy
        </Button>
      </div>
      <span className="small muted">Use in: {definition.contexts.join(", ")}</span>
    </div>
  );
}

function CopyRow({
  tag,
  label,
  onCopy,
}: {
  tag: string;
  label: string;
  onCopy: (value: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div
      className="row"
      style={{
        justifyContent: "space-between",
        border: "1px solid var(--border)",
        borderRadius: 8,
        padding: "0.5rem 0.65rem",
      }}
    >
      <div style={{ display: "grid", gap: 2, minWidth: 0 }}>
        <code style={codeStyle}>{tag}</code>
        <span
          className="small muted"
          style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        >
          {label}
        </span>
      </div>
      <Button
        variant="secondary"
        icon={copied ? <Check size={13} /> : <Copy size={13} />}
        onClick={() => {
          onCopy(tag);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
