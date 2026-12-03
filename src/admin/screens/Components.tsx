import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, Plus, RefreshCw, Save, Sparkles, Trash2, Wand2, Eye } from "lucide-react";
import { api, errorMessage } from "../api";
import type { AiGenerationResult, ComponentView, Paged } from "../types";
import { useAsync, useDebounced } from "../hooks";
import { useRouter } from "../router";
import { slugify, truncate } from "../utils";
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  Modal,
  PageHeader,
  Pagination,
  Select,
  Spinner,
  TextArea,
  TextInput,
  Toggle,
  formatDate,
  useToast,
} from "../ui";

const COMPONENT_TYPES = ["header", "footer", "sidebar", "section", "carousel", "breadcrumb", "cta", "custom"] as const;

interface ComponentDraft {
  id: string | null;
  name: string;
  slug: string;
  type: string;
  description: string;
  html: string;
  css: string;
  includeInAi: boolean;
  updatedAt: string | null;
}

function blank(): ComponentDraft {
  return {
    id: null,
    name: "",
    slug: "",
    type: "section",
    description: "",
    html: "",
    css: "",
    includeInAi: true,
    updatedAt: null,
  };
}

function fromView(component: ComponentView): ComponentDraft {
  return {
    id: component.id,
    name: component.name,
    slug: component.slug,
    type: component.type,
    description: component.description,
    html: component.html,
    css: component.css,
    includeInAi: component.includeInAi,
    updatedAt: component.updatedAt,
  };
}

export function ComponentsScreen({ id }: { id?: string }) {
  if (id) return <ComponentEditor id={id} />;
  return <ComponentList />;
}

function ComponentList() {
  const { navigate } = useRouter();
  const { notify } = useToast();
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const debounced = useDebounced(query);
  const [toDelete, setToDelete] = useState<ComponentView | null>(null);

  const list = useAsync(
    () => api<Paged<ComponentView>>(`/api/admin/components?page=${page}&perPage=20&q=${encodeURIComponent(debounced)}`),
    [page, debounced],
  );

  async function confirmDelete() {
    if (!toDelete) return;
    try {
      await api(`/api/admin/components/${toDelete.id}`, { method: "DELETE" });
      notify("Component deleted", "success");
      setToDelete(null);
      list.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  return (
    <>
      <PageHeader
        title="Components"
        subtitle="Reusable blocks embedded with {{component:slug}} — and shared with the AI context."
        actions={
          <Button variant="primary" icon={<Plus size={15} />} onClick={() => navigate("/admin/components/new")}>
            New component
          </Button>
        }
      />

      <div className="toolbar">
        <TextInput
          className="search"
          placeholder="Search components…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setPage(1);
          }}
        />
        <Button icon={<RefreshCw size={14} />} onClick={list.reload}>
          Refresh
        </Button>
      </div>

      {list.loading && !list.data ? <Spinner label="Loading components" /> : null}
      {list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : null}

      {list.data ? (
        <Card className="tight">
          {list.data.items.length === 0 ? (
            <EmptyState
              title="No components yet"
              description="Build a header, footer, CTA, or any reusable section."
              action={
                <Button variant="primary" icon={<Plus size={15} />} onClick={() => navigate("/admin/components/new")}>
                  New component
                </Button>
              }
            />
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Slug</th>
                    <th>Type</th>
                    <th>AI</th>
                    <th>Updated</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <button
                          className="btn btn-ghost btn-sm"
                          style={{ padding: 0, fontWeight: 600, color: "var(--slate)" }}
                          onClick={() => navigate(`/admin/components/${item.id}`)}
                        >
                          {item.name}
                        </button>
                        <div className="small muted">{truncate(item.description || item.html.replace(/<[^>]*>/g, " "), 60)}</div>
                      </td>
                      <td>
                        <span className="inline-code">{`{{component:${item.slug}}}`}</span>
                      </td>
                      <td className="muted small">{item.type}</td>
                      <td className="muted small">{item.includeInAi ? "Yes" : "No"}</td>
                      <td className="muted small">{formatDate(item.updatedAt)}</td>
                      <td>
                        <div className="row-actions">
                          <IconButton label="Edit" onClick={() => navigate(`/admin/components/${item.id}`)}>
                            <Wand2 size={15} />
                          </IconButton>
                          <IconButton label="Delete" className="is-danger" onClick={() => setToDelete(item)}>
                            <Trash2 size={15} />
                          </IconButton>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pagination page={list.data.page} totalPages={list.data.totalPages} onPage={setPage} />
        </Card>
      ) : null}

      <ConfirmDialog
        open={Boolean(toDelete)}
        title="Delete component?"
        message={`Delete "${toDelete?.name ?? ""}"? Pages embedding it will show a missing-component comment.`}
        confirmLabel="Delete"
        onConfirm={() => void confirmDelete()}
        onClose={() => setToDelete(null)}
      />
    </>
  );
}

function ComponentEditor({ id }: { id: string }) {
  const { navigate } = useRouter();
  const { notify } = useToast();
  const isNew = id === "new";
  const loaded = useAsync(
    async () => {
      if (isNew) return null;
      return (await api<{ component: ComponentView }>(`/api/admin/components/${id}`)).component;
    },
    [id],
  );

  const [draft, setDraft] = useState<ComponentDraft>(blank);
  const [saving, setSaving] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [dryRunHtml, setDryRunHtml] = useState<string | null>(null);
  const [dryRunErrors, setDryRunErrors] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (loaded.data) setDraft(fromView(loaded.data));
    else if (isNew) setDraft(blank());
  }, [loaded.data, isNew]);

  function update<K extends keyof ComponentDraft>(key: K, value: ComponentDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function onName(value: string) {
    setDraft((current) => {
      const next = { ...current, name: value };
      if (!current.slug || current.slug === slugify(current.name)) next.slug = slugify(value);
      return next;
    });
  }

  async function save() {
    if (!draft.name.trim() || !draft.slug.trim()) {
      notify("Name and slug are required", "warning");
      return;
    }
    setSaving(true);
    try {
      const body = {
        name: draft.name,
        slug: draft.slug,
        type: draft.type,
        description: draft.description,
        html: draft.html,
        css: draft.css,
        includeInAi: draft.includeInAi,
      };
      if (isNew) {
        const result = await api<{ component: ComponentView }>("/api/admin/components", { method: "POST", body });
        notify("Component created", "success");
        navigate(`/admin/components/${result.component.id}`);
      } else {
        const result = await api<{ component: ComponentView }>(`/api/admin/components/${id}`, { method: "PUT", body });
        setDraft(fromView(result.component));
        notify("Component saved", "success");
      }
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    try {
      await api(`/api/admin/components/${id}`, { method: "DELETE" });
      notify("Component deleted", "success");
      navigate("/admin/components");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  async function dryRun() {
    setBusy(true);
    try {
      const result = await api<{ html: string | null; warnings: string[]; errors: string[] }>(`/api/admin/components/${id}/dry-run`, { method: "POST" });
      setDryRunHtml(result.html ?? null);
      setDryRunErrors([...(result.warnings ?? []), ...(result.errors ?? [])]);
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(false);
    }
  }

  async function generate(event: FormEvent) {
    event.preventDefault();
    if (!aiPrompt.trim()) return;
    setBusy(true);
    try {
      const result = await api<AiGenerationResult>("/api/admin/ai/generate", {
        method: "POST",
        body: { kind: "component", prompt: aiPrompt, context: {} },
      });
      const artifact = result.result as {
        name?: string;
        slug?: string;
        type?: string;
        description?: string;
        html?: string;
        css?: string;
        includeInAi?: boolean;
      };
      setDraft((current) => ({
        ...current,
        name: artifact.name ?? current.name,
        slug: artifact.slug ?? current.slug,
        type: artifact.type ?? current.type,
        description: artifact.description ?? current.description,
        html: artifact.html ?? current.html,
        css: artifact.css ?? current.css,
        includeInAi: artifact.includeInAi ?? current.includeInAi,
      }));
      notify("AI component draft applied", "success");
      setAiOpen(false);
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(false);
    }
  }

  if (loaded.loading && !loaded.data && !isNew) return <Spinner label="Loading component" />;
  if (loaded.error) return <ErrorState message={loaded.error} onRetry={loaded.reload} />;

  return (
    <>
      <PageHeader
        title={isNew ? "New component" : draft.name || "Untitled component"}
        subtitle={isNew ? "Reusable markup exposed to pages and AI." : `{{component:${draft.slug}}}`}
        actions={
          <>
            <Button icon={<ArrowLeft size={15} />} onClick={() => navigate("/admin/components")}>
              Back
            </Button>
            {!isNew ? (
              <>
                <Button icon={<Eye size={15} />} onClick={() => void dryRun()} disabled={busy}>
                  {busy ? "Checking…" : "Preview"}
                </Button>
              </>
            ) : null}
            <Button variant="primary" icon={<Save size={15} />} onClick={() => void save()} disabled={saving}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </>
        }
      />

      <div className="editor-grid">
        <div>
          <Card>
            <div className="form-grid">
              <Field label="Name" required>
                <TextInput value={draft.name} onChange={(event) => onName(event.target.value)} placeholder="Site header" />
              </Field>
              <Field label="Slug" required>
                <TextInput
                  value={draft.slug}
                  onChange={(event) => update("slug", slugify(event.target.value))}
                  placeholder="site-header"
                />
              </Field>
            </div>
            <Field label="Description">
              <TextInput value={draft.description} onChange={(event) => update("description", event.target.value)} />
            </Field>
            <Field label="HTML" hint="Use {{component:slug}} for nested components and {{gallery:slug}} for galleries.">
              <TextArea
                className="code"
                value={draft.html}
                onChange={(event) => update("html", event.target.value)}
                rows={16}
                spellCheck={false}
              />
            </Field>
            <Field label="CSS">
              <TextArea
                className="code"
                value={draft.css}
                onChange={(event) => update("css", event.target.value)}
                rows={6}
                spellCheck={false}
              />
            </Field>
          </Card>
        </div>

        <div>
          <Card title="Settings">
            <Field label="Type">
              <Select value={draft.type} onChange={(event) => update("type", event.target.value)}>
                {COMPONENT_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </Select>
            </Field>
            <Toggle
              checked={draft.includeInAi}
              onChange={(value) => update("includeInAi", value)}
              label="Include in AI context"
              hint="Lets the AI generator reuse this component on new pages."
            />
            <p className="small muted">Last updated {formatDate(draft.updatedAt)}</p>
          </Card>

          <Card title="Actions">
            <div className="stack">
              <Button variant="subtle" icon={<Sparkles size={15} />} onClick={() => setAiOpen(true)}>
                Generate with AI
              </Button>
              {!isNew ? (
                <Button variant="danger" icon={<Trash2 size={15} />} onClick={() => setConfirmDelete(true)}>
                  Delete component
                </Button>
              ) : null}
            </div>
          </Card>
        </div>
      </div>

      <Modal
        open={aiOpen}
        title="Generate component with AI"
        onClose={() => setAiOpen(false)}
        footer={
          <>
            <Button onClick={() => setAiOpen(false)}>Cancel</Button>
            <Button variant="primary" icon={<Sparkles size={15} />} onClick={(event) => void generate(event as unknown as FormEvent)} disabled={busy}>
              {busy ? "Generating…" : "Generate"}
            </Button>
          </>
        }
      >
        <Field label="Describe the component">
          <TextArea
            value={aiPrompt}
            onChange={(event) => setAiPrompt(event.target.value)}
            rows={4}
            placeholder="A testimonial section with three quotes and a subtle border."
          />
        </Field>
      </Modal>

      <Modal
        open={Boolean(dryRunHtml)}
        title="Dry run results"
        onClose={() => { setDryRunHtml(null); setDryRunErrors([]); }}
        wide
      >
        {dryRunErrors.length > 0 ? (
          <div className="stack" style={{ gap: "0.75rem" }}>
            <div className="card tone-danger" style={{ padding: "1rem", borderRadius: "6px", background: "var(--cf-danger)", color: "white" }}>
              <strong style={{ display: "block", marginBottom: "0.5rem" }}>Render would fail</strong>
              <ul style={{ margin: 0, paddingLeft: "1.25rem", fontSize: "0.9rem" }}>
                {dryRunErrors.map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
            </div>
            {dryRunHtml ? (
              <div>
                <p className="small muted">Partial render below:</p>
                <iframe title="Component preview" src={`data:text/html;charset=utf-8,${encodeURIComponent(dryRunHtml)}`} style={{ width: "100%", height: "50vh", border: "1px solid var(--cf-border)", borderRadius: "6px" }} />
              </div>
            ) : null}
          </div>
        ) : dryRunHtml ? (
          <div>
            <p className="small muted">No issues found.</p>
            <iframe title="Component preview" src={`data:text/html;charset=utf-8,${encodeURIComponent(dryRunHtml)}`} style={{ width: "100%", height: "50vh", border: 0 }} />
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete component?"
        message="This permanently removes the component."
        confirmLabel="Delete"
        onConfirm={() => void remove()}
        onClose={() => setConfirmDelete(false)}
      />
    </>
  );
}
