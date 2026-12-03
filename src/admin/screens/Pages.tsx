import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, Eye, Plus, RefreshCw, Save, Sparkles, Trash2, Wand2, Bug } from "lucide-react";
import { api, errorMessage } from "../api";
import type { AiGenerationResult, PageView, Paged, RevisionView } from "../types";
import { useAsync, useDebounced } from "../hooks";
import { useRouter } from "../router";
import { slugify, pathFromSlug, truncate } from "../utils";
import {
  Badge,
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
  statusTone,
  useToast,
} from "../ui";

interface PageDraft {
  id: string | null;
  title: string;
  slug: string;
  path: string;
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
  updatedAt: string | null;
}

function blankDraft(): PageDraft {
  return {
    id: null,
    title: "",
    slug: "",
    path: "/",
    html: "",
    css: "",
    excerpt: "",
    seoTitle: "",
    seoDescription: "",
    ogImage: "",
    status: "draft",
    template: "page",
    includeHeader: true,
    includeFooter: true,
    allowScripts: false,
    publishedVersion: 0,
    publishedAt: null,
    updatedAt: null,
  };
}

function fromView(page: PageView): PageDraft {
  return {
    id: page.id,
    title: page.title,
    slug: page.slug,
    path: page.path,
    html: page.html,
    css: page.css,
    excerpt: page.excerpt,
    seoTitle: page.seoTitle,
    seoDescription: page.seoDescription,
    ogImage: page.ogImage,
    status: page.status,
    template: page.template,
    includeHeader: page.includeHeader,
    includeFooter: page.includeFooter,
    allowScripts: page.allowScripts,
    publishedVersion: page.publishedVersion,
    publishedAt: page.publishedAt,
    updatedAt: page.updatedAt,
  };
}

function toBody(draft: PageDraft) {
  return {
    title: draft.title,
    slug: draft.slug,
    path: draft.path,
    html: draft.html,
    css: draft.css,
    excerpt: draft.excerpt,
    seoTitle: draft.seoTitle,
    seoDescription: draft.seoDescription,
    ogImage: draft.ogImage,
    status: draft.status,
    template: draft.template,
    includeHeader: draft.includeHeader,
    includeFooter: draft.includeFooter,
    allowScripts: draft.allowScripts,
  };
}

export function PagesScreen({ id }: { id?: string }) {
  if (id) return <PageEditor id={id} />;
  return <PageList />;
}

function PageList() {
  const { navigate } = useRouter();
  const { notify } = useToast();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const debounced = useDebounced(query);
  const [toDelete, setToDelete] = useState<PageView | null>(null);

  const list = useAsync(
    () =>
      api<Paged<PageView>>(
        `/api/admin/pages?page=${page}&perPage=20&status=${encodeURIComponent(status)}&q=${encodeURIComponent(debounced)}`,
      ),
    [page, status, debounced],
  );

  async function confirmDelete() {
    if (!toDelete) return;
    try {
      await api(`/api/admin/pages/${toDelete.id}`, { method: "DELETE" });
      notify("Page deleted", "success");
      setToDelete(null);
      list.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  return (
    <>
      <PageHeader
        title="Pages"
        subtitle="Static pages rendered at the edge and published instantly from KV."
        actions={
          <Button variant="primary" icon={<Plus size={15} />} onClick={() => navigate("/admin/pages/new")}>
            New page
          </Button>
        }
      />

      <div className="toolbar">
        <TextInput
          className="search"
          placeholder="Search pages…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setPage(1);
          }}
        />
        <Select
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
          style={{ maxWidth: 170 }}
        >
          <option value="">All statuses</option>
          <option value="published">Published</option>
          <option value="draft">Draft</option>
        </Select>
        <Button icon={<RefreshCw size={14} />} onClick={list.reload}>
          Refresh
        </Button>
      </div>

      {list.loading && !list.data ? <Spinner label="Loading pages" /> : null}
      {list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : null}

      {list.data ? (
        <Card className="tight">
          {list.data.items.length === 0 ? (
            <EmptyState
              title="No pages yet"
              description="Create your first page, or generate one with AI."
              action={
                <Button variant="primary" icon={<Plus size={15} />} onClick={() => navigate("/admin/pages/new")}>
                  New page
                </Button>
              }
            />
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Title</th>
                    <th>Path</th>
                    <th>Status</th>
                    <th>Version</th>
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
                          onClick={() => navigate(`/admin/pages/${item.id}`)}
                        >
                          {item.title}
                        </button>
                        <div className="small muted">{item.excerpt ? truncate(item.excerpt, 70) : item.slug}</div>
                      </td>
                      <td>
                        <span className="inline-code">{item.path}</span>
                      </td>
                      <td>
                        <Badge tone={statusTone(item.status)}>{item.status}</Badge>
                      </td>
                      <td className="muted small">v{item.publishedVersion || 0}</td>
                      <td className="muted small">{formatDate(item.updatedAt)}</td>
                      <td>
                        <div className="row-actions">
                          <IconButton label="Edit" onClick={() => navigate(`/admin/pages/${item.id}`)}>
                            <Wand2 size={15} />
                          </IconButton>
                          <IconButton
                            label="Delete"
                            className="is-danger"
                            onClick={() => setToDelete(item)}
                          >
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
        title="Delete page?"
        message={`Delete "${toDelete?.title ?? ""}"? This removes the published version from KV.`}
        confirmLabel="Delete"
        onConfirm={() => void confirmDelete()}
        onClose={() => setToDelete(null)}
      />
    </>
  );
}

function PageEditor({ id }: { id: string }) {
  const { navigate } = useRouter();
  const { notify } = useToast();
  const isNew = id === "new";
  const loaded = useAsync(
    async () => {
      if (isNew) return null;
      const data = await api<{ page: PageView }>(`/api/admin/pages/${id}`);
      return data.page;
    },
    [id],
  );

  const [draft, setDraft] = useState<PageDraft>(blankDraft);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [dryRunHtml, setDryRunHtml] = useState<string | null>(null);
  const [dryRunErrors, setDryRunErrors] = useState<string[]>([]);
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiOpen, setAiOpen] = useState(false);

  useEffect(() => {
    if (loaded.data) setDraft(fromView(loaded.data));
    else if (isNew) setDraft(blankDraft());
  }, [loaded.data, isNew]);

  const revisions = useAsync(
    async () => {
      if (isNew || !revisionsOpen) return { items: [] as RevisionView[] };
      return api<{ items: RevisionView[] }>(`/api/admin/pages/${id}/revisions`);
    },
    [id, revisionsOpen],
  );

  function update<K extends keyof PageDraft>(key: K, value: PageDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function onTitle(value: string) {
    setDraft((current) => {
      const next = { ...current, title: value };
      if (!current.slug || current.slug === slugify(current.title)) {
        const slug = slugify(value);
        next.slug = slug;
        next.path = pathFromSlug(slug);
      }
      return next;
    });
  }

  function onSlug(value: string) {
    const slug = slugify(value);
    setDraft((current) => ({ ...current, slug, path: pathFromSlug(slug) }));
  }

  async function save(): Promise<PageView | null> {
    if (!draft.title.trim() || !draft.slug.trim()) {
      notify("Title and slug are required", "warning");
      return null;
    }
    setSaving(true);
    try {
      const body = toBody(draft);
      const result = isNew
        ? await api<{ page: PageView; publishError: string | null }>("/api/admin/pages", { method: "POST", body })
        : await api<{ page: PageView; publishError: string | null }>(`/api/admin/pages/${id}`, { method: "PUT", body });
      if (result.publishError) notify(`Saved, but publish failed: ${result.publishError}`, "warning");
      else notify("Page saved", "success");
      if (isNew) navigate(`/admin/pages/${result.page.id}`);
      else setDraft(fromView(result.page));
      return result.page;
    } catch (cause) {
      notify(errorMessage(cause), "danger");
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function publish() {
    if (isNew || draft.id === null) {
      const saved = await save();
      if (!saved) return;
      setBusy("publish");
      try {
        await api(`/api/admin/pages/${saved.id}/publish`, { method: "POST" });
        notify("Page published", "success");
        const refreshed = await api<{ page: PageView }>(`/api/admin/pages/${saved.id}`);
        setDraft(fromView(refreshed.page));
      } catch (cause) {
        notify(errorMessage(cause), "danger");
      } finally {
        setBusy(null);
      }
      return;
    }
    setBusy("publish");
    try {
      await api(`/api/admin/pages/${id}/publish`, { method: "POST" });
      notify("Page published", "success");
      const refreshed = await api<{ page: PageView }>(`/api/admin/pages/${id}`);
      setDraft(fromView(refreshed.page));
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function unpublish() {
    setBusy("unpublish");
    try {
      await api(`/api/admin/pages/${id}/unpublish`, { method: "POST" });
      notify("Page unpublished", "success");
      const refreshed = await api<{ page: PageView }>(`/api/admin/pages/${id}`);
      setDraft(fromView(refreshed.page));
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function preview() {
    setBusy("preview");
    try {
      const result = await api<{ url: string }>(`/api/admin/pages/${id}/preview`, { method: "POST" });
      setPreviewUrl(result.url);
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function dryRun() {
    setBusy("dry-run");
    try {
      const result = await api<{ html: string | null; warnings: string[]; errors: string[] }>(`/api/admin/pages/${id}/dry-run`, { method: "POST" });
      setDryRunHtml(result.html ?? null);
      setDryRunErrors([...(result.warnings ?? []), ...(result.errors ?? [])]);
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    try {
      await api(`/api/admin/pages/${id}`, { method: "DELETE" });
      notify("Page deleted", "success");
      navigate("/admin/pages");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  async function generate(event: FormEvent) {
    event.preventDefault();
    if (!aiPrompt.trim()) return;
    setBusy("ai");
    try {
      const result = await api<AiGenerationResult>("/api/admin/ai/generate", {
        method: "POST",
        body: { kind: "page", prompt: aiPrompt, context: {} },
      });
      const artifact = result.result as {
        title?: string;
        slug?: string;
        path?: string;
        excerpt?: string;
        seoTitle?: string;
        seoDescription?: string;
        html?: string;
        css?: string;
      };
      setDraft((current) => ({
        ...current,
        title: artifact.title ?? current.title,
        slug: artifact.slug ?? current.slug,
        path: artifact.path ?? current.path,
        excerpt: artifact.excerpt ?? current.excerpt,
        seoTitle: artifact.seoTitle ?? current.seoTitle,
        seoDescription: artifact.seoDescription ?? current.seoDescription,
        html: artifact.html ?? current.html,
        css: artifact.css ?? current.css,
      }));
      notify("AI draft applied. Review, then save.", "success");
      setAiOpen(false);
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  if (loaded.loading && !loaded.data && !isNew) return <Spinner label="Loading page" />;
  if (loaded.error) return <ErrorState message={loaded.error} onRetry={loaded.reload} />;

  return (
    <>
      <PageHeader
        title={isNew ? "New page" : draft.title || "Untitled page"}
        subtitle={isNew ? "Create a page and publish it from the edge." : draft.path}
        actions={
          <>
            <Button icon={<ArrowLeft size={15} />} onClick={() => navigate("/admin/pages")}>
              Back
            </Button>
            {!isNew ? (
              <>
                <Button icon={<Eye size={15} />} onClick={() => void preview()} disabled={busy === "preview"}>
                  Preview
                </Button>
                <Button variant="subtle" icon={<Bug size={15} />} onClick={() => void dryRun()} disabled={busy === "dry-run"}>
                  {busy === "dry-run" ? "Checking…" : "Dry run"}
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
            <Field label="Title" required>
              <TextInput value={draft.title} onChange={(event) => onTitle(event.target.value)} placeholder="About us" />
            </Field>
            <div className="form-grid">
              <Field label="Slug" required hint="Lowercase, hyphenated.">
                <TextInput value={draft.slug} onChange={(event) => onSlug(event.target.value)} placeholder="about-us" />
              </Field>
              <Field label="Path" required>
                <TextInput value={draft.path} onChange={(event) => update("path", event.target.value)} />
              </Field>
            </div>
            <Field label="Excerpt" hint="Short summary used in listings and SEO fallbacks.">
              <TextArea value={draft.excerpt} onChange={(event) => update("excerpt", event.target.value)} rows={2} />
            </Field>
            <Field label="HTML" hint="Use {{component:slug}} to embed reusable components.">
              <TextArea
                className="code"
                value={draft.html}
                onChange={(event) => update("html", event.target.value)}
                rows={16}
                spellCheck={false}
              />
            </Field>
            <Field label="Page CSS" hint="Optional CSS injected into this page.">
              <TextArea
                className="code"
                value={draft.css}
                onChange={(event) => update("css", event.target.value)}
                rows={6}
                spellCheck={false}
              />
            </Field>
          </Card>

          <Card title="SEO">
            <Field label="SEO title">
              <TextInput value={draft.seoTitle} onChange={(event) => update("seoTitle", event.target.value)} />
            </Field>
            <Field label="SEO description">
              <TextArea
                value={draft.seoDescription}
                onChange={(event) => update("seoDescription", event.target.value)}
                rows={2}
              />
            </Field>
            <Field label="Open Graph image URL">
              <TextInput value={draft.ogImage} onChange={(event) => update("ogImage", event.target.value)} type="url" />
            </Field>
          </Card>
        </div>

        <div>
          <Card title="Publish">
            <div className="row" style={{ justifyContent: "space-between", marginBottom: "0.75rem" }}>
              <Badge tone={statusTone(draft.status)}>{draft.status}</Badge>
              <span className="small muted">v{draft.publishedVersion || 0}</span>
            </div>
            <p className="small muted" style={{ marginBottom: "1rem" }}>
              Last updated {formatDate(draft.updatedAt)}
              {draft.publishedAt ? ` · published ${formatDate(draft.publishedAt)}` : ""}
            </p>
            <div className="stack">
              <Button variant="primary" onClick={() => void publish()} disabled={busy !== null}>
                {busy === "publish" ? "Publishing…" : "Publish now"}
              </Button>
              {!isNew && draft.status === "published" ? (
                <Button onClick={() => void unpublish()} disabled={busy !== null}>
                  {busy === "unpublish" ? "Unpublishing…" : "Unpublish"}
                </Button>
              ) : null}
              {!isNew ? (
                <>
                  <Button variant="subtle" icon={<Sparkles size={15} />} onClick={() => setAiOpen(true)}>
                    Generate with AI
                  </Button>
                  <Button onClick={() => setRevisionsOpen(true)}>Revision history</Button>
                  <Button variant="danger" icon={<Trash2 size={15} />} onClick={() => setConfirmDelete(true)}>
                    Delete page
                  </Button>
                </>
              ) : null}
            </div>
          </Card>

          <Card title="Template">
            <Field label="Template">
              <Select
                value={draft.template}
                onChange={(event) => update("template", event.target.value as PageDraft["template"])}
              >
                <option value="page">Page</option>
                <option value="landing">Landing</option>
                <option value="system">System</option>
              </Select>
            </Field>
            <Toggle
              checked={draft.includeHeader}
              onChange={(value) => update("includeHeader", value)}
              label="Include default header"
              hint="Uses the Appearance slot when set."
            />
            <Toggle
              checked={draft.includeFooter}
              onChange={(value) => update("includeFooter", value)}
              label="Include default footer"
              hint="Uses the Appearance slot when set."
            />
            <Toggle
              checked={draft.allowScripts}
              onChange={(value) => update("allowScripts", value)}
              label="Allow scripts"
              hint="Scripts are stripped when disabled."
            />
          </Card>
        </div>
      </div>

      <Modal open={Boolean(previewUrl)} title="Preview" onClose={() => setPreviewUrl(null)} wide>
        {previewUrl ? <iframe title="Page preview" src={previewUrl} style={{ width: "100%", height: "70vh", border: 0 }} /> : null}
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
              <strong style={{ display: "block", marginBottom: "0.5rem" }}>Publish would fail</strong>
              <ul style={{ margin: 0, paddingLeft: "1.25rem", fontSize: "0.9rem" }}>
                {dryRunErrors.map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
            </div>
            {dryRunHtml ? (
              <div>
                <p className="small muted">Partial render below (errors above would still block publish):</p>
                <iframe title="Dry run preview" src={`data:text/html;charset=utf-8,${encodeURIComponent(dryRunHtml)}`} style={{ width: "100%", height: "50vh", border: "1px solid var(--cf-border)", borderRadius: "6px" }} />
              </div>
            ) : null}
          </div>
        ) : dryRunHtml ? (
          <div>
            <p className="small muted">No issues found. Publish should succeed.</p>
            <iframe title="Dry run preview" src={`data:text/html;charset=utf-8,${encodeURIComponent(dryRunHtml)}`} style={{ width: "100%", height: "70vh", border: 0 }} />
          </div>
        ) : null}
      </Modal>

      <Modal open={revisionsOpen} title="Revision history" onClose={() => setRevisionsOpen(false)} wide>
        {revisions.loading ? <Spinner label="Loading revisions" /> : null}
        {revisions.data && revisions.data.items.length === 0 ? (
          <p className="muted small">No revisions recorded yet.</p>
        ) : null}
        <div className="stack">
          {revisions.data?.items.map((revision) => (
            <div key={revision.id} className="row" style={{ justifyContent: "space-between" }}>
              <div>
                <strong style={{ fontSize: "0.88rem" }}>{revision.title}</strong>
                <div className="small muted">v{revision.revisionNumber} · {formatDate(revision.createdAt)}</div>
              </div>
              <span className="small muted">{truncate(revision.html.replace(/<[^>]*>/g, " "), 60)}</span>
            </div>
          ))}
        </div>
      </Modal>

      <Modal
        open={aiOpen}
        title="Generate page with AI"
        onClose={() => setAiOpen(false)}
        footer={
          <>
            <Button onClick={() => setAiOpen(false)}>Cancel</Button>
            <Button variant="primary" icon={<Sparkles size={15} />} onClick={(event) => void generate(event as unknown as FormEvent)} disabled={busy === "ai"}>
              {busy === "ai" ? "Generating…" : "Generate"}
            </Button>
          </>
        }
      >
        <Field label="What should this page contain?">
          <TextArea
            value={aiPrompt}
            onChange={(event) => setAiPrompt(event.target.value)}
            rows={4}
            placeholder="A pricing page with three tiers, FAQ, and a closing CTA."
          />
        </Field>
        <p className="small muted">AI output replaces the current title, HTML, CSS, and SEO fields. Nothing is published automatically.</p>
      </Modal>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete page?"
        message="This deletes the page and removes its published HTML from KV."
        confirmLabel="Delete"
        onConfirm={() => void remove()}
        onClose={() => setConfirmDelete(false)}
      />
    </>
  );
}
