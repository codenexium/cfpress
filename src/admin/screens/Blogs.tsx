import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, Plus, RefreshCw, Save, Sparkles, Trash2, Wand2, Bug } from "lucide-react";
import { api, errorMessage } from "../api";
import type { AiGenerationResult, BlogListSettings, Paged, PostView, TaxonomyView } from "../types";
import { CollectionDesign } from "../CollectionDesign";
import { useAsync, useDebounced } from "../hooks";
import { useRouter } from "../router";
import { slugify, truncate } from "../utils";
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
  Tabs,
  TextArea,
  TextInput,
  Toggle,
  formatDate,
  statusTone,
  useToast,
} from "../ui";

type BlogTab = "posts" | "categories" | "tags";

interface PostDraft {
  id: string | null;
  title: string;
  slug: string;
  path: string;
  excerpt: string;
  html: string;
  css: string;
  coverMediaId: string;
  categoryId: string;
  tagIds: string[];
  status: "draft" | "published";
  seoTitle: string;
  seoDescription: string;
  includeHeader: boolean;
  includeFooter: boolean;
  allowScripts: boolean;
  publishedVersion: number;
  publishedAt: string | null;
  updatedAt: string | null;
}

function blank(): PostDraft {
  return {
    id: null,
    title: "",
    slug: "",
    path: "/blog/",
    excerpt: "",
    html: "",
    css: "",
    coverMediaId: "",
    categoryId: "",
    tagIds: [],
    status: "draft",
    seoTitle: "",
    seoDescription: "",
    includeHeader: true,
    includeFooter: true,
    allowScripts: false,
    publishedVersion: 0,
    publishedAt: null,
    updatedAt: null,
  };
}

function fromView(post: PostView, tagIds: string[]): PostDraft {
  return {
    id: post.id,
    title: post.title,
    slug: post.slug,
    path: post.path,
    excerpt: post.excerpt,
    html: post.html,
    css: post.css,
    coverMediaId: post.coverMediaId ?? "",
    categoryId: post.categoryId ?? "",
    tagIds,
    status: post.status,
    seoTitle: post.seoTitle,
    seoDescription: post.seoDescription,
    includeHeader: post.includeHeader,
    includeFooter: post.includeFooter,
    allowScripts: post.allowScripts,
    publishedVersion: post.publishedVersion,
    publishedAt: post.publishedAt,
    updatedAt: post.updatedAt,
  };
}

function toBody(draft: PostDraft) {
  return {
    title: draft.title,
    slug: draft.slug,
    path: draft.path,
    excerpt: draft.excerpt,
    html: draft.html,
    css: draft.css,
    coverMediaId: draft.coverMediaId,
    categoryId: draft.categoryId,
    tagIds: draft.tagIds,
    status: draft.status,
    seoTitle: draft.seoTitle,
    seoDescription: draft.seoDescription,
    includeHeader: draft.includeHeader,
    includeFooter: draft.includeFooter,
    allowScripts: draft.allowScripts,
  };
}

export function BlogsScreen({ id }: { id?: string }) {
  if (id) return <PostEditor id={id} />;
  return <BlogList />;
}

function BlogList() {
  const { navigate } = useRouter();
  const { notify } = useToast();
  const [tab, setTab] = useState<BlogTab>("posts");
  const [listDesignOpen, setListDesignOpen] = useState(false);
  const [blogListSettingsState, setBlogListSettingsState] = useState<BlogListSettings | null>(null);
  const [listDesignBusy, setListDesignBusy] = useState(false);

  async function loadListDesign() {
    try {
      const settings = await api<{ settings: BlogListSettings }>("/api/admin/blog-list");
      setBlogListSettingsState(settings.settings);
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  async function saveListDesign() {
    if (!blogListSettingsState) return;
    setListDesignBusy(true);
    try {
      await api("/api/admin/blog-list", {
        method: "PUT",
        body: { settings: blogListSettingsState },
      });
      notify("Blog list design saved", "success");
      setListDesignOpen(false);
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setListDesignBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Blogs"
        subtitle="Posts, categories, and tags with edge-rendered index and RSS."
        actions={
          <>
            <Button variant="primary" icon={<Plus size={15} />} onClick={() => navigate("/admin/blogs/new")}>
              New post
            </Button>
            <Button variant="subtle" icon={<Wand2 size={15} />} onClick={() => void loadListDesign()} disabled={listDesignBusy}>
              {listDesignBusy ? "Loading…" : "List design"}
            </Button>
          </>
        }
      />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: "posts", label: "Posts" },
          { value: "categories", label: "Categories" },
          { value: "tags", label: "Tags" },
        ]}
      />
      {tab === "posts" ? <PostsTable /> : null}
      {tab === "categories" ? <TaxonomyManager kind="categories" /> : null}
      {tab === "tags" ? <TaxonomyManager kind="tags" /> : null}

      <Modal
        open={listDesignOpen}
        title="Blog list design"
        onClose={() => setListDesignOpen(false)}
        footer={
          <>
            <Button onClick={() => setListDesignOpen(false)}>Close</Button>
            <Button variant="primary" onClick={() => void saveListDesign()} disabled={listDesignBusy}>
              {listDesignBusy ? "Saving…" : "Save design"}
            </Button>
          </>
        }
      >
        {blogListSettingsState ? (
          <CollectionDesign
            target="blog-list"
            value={blogListSettingsState}
            onChange={(settings) => setBlogListSettingsState(settings as BlogListSettings)}
          />
        ) : null}
      </Modal>
    </>
  );
}

function PostsTable() {
  const { navigate } = useRouter();
  const { notify } = useToast();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const debounced = useDebounced(query);
  const [toDelete, setToDelete] = useState<PostView | null>(null);

  const list = useAsync(
    () =>
      api<Paged<PostView>>(
        `/api/admin/blogs?page=${page}&perPage=20&status=${encodeURIComponent(status)}&q=${encodeURIComponent(debounced)}`,
      ),
    [page, status, debounced],
  );

  async function confirmDelete() {
    if (!toDelete) return;
    try {
      await api(`/api/admin/blogs/${toDelete.id}`, { method: "DELETE" });
      notify("Post deleted", "success");
      setToDelete(null);
      list.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  return (
    <>
      <div className="toolbar">
        <TextInput
          className="search"
          placeholder="Search posts…"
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

      {list.loading && !list.data ? <Spinner label="Loading posts" /> : null}
      {list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : null}

      {list.data ? (
        <Card className="tight">
          {list.data.items.length === 0 ? (
            <EmptyState
              title="No posts yet"
              description="Write a post, or let AI draft one from a prompt."
              action={
                <Button variant="primary" icon={<Plus size={15} />} onClick={() => navigate("/admin/blogs/new")}>
                  New post
                </Button>
              }
            />
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Title</th>
                    <th>Category</th>
                    <th>Status</th>
                    <th>Published</th>
                    <th>Updated</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((post) => (
                    <tr key={post.id}>
                      <td>
                        <button
                          className="btn btn-ghost btn-sm"
                          style={{ padding: 0, fontWeight: 600, color: "var(--slate)" }}
                          onClick={() => navigate(`/admin/blogs/${post.id}`)}
                        >
                          {post.title}
                        </button>
                        <div className="small muted">{truncate(post.excerpt, 70)}</div>
                      </td>
                      <td className="muted small">{post.categoryName || "—"}</td>
                      <td>
                        <Badge tone={statusTone(post.status)}>{post.status}</Badge>
                      </td>
                      <td className="muted small">{formatDate(post.publishedAt)}</td>
                      <td className="muted small">{formatDate(post.updatedAt)}</td>
                      <td>
                        <div className="row-actions">
                          <IconButton label="Edit" onClick={() => navigate(`/admin/blogs/${post.id}`)}>
                            <Wand2 size={15} />
                          </IconButton>
                          <IconButton label="Delete" className="is-danger" onClick={() => setToDelete(post)}>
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
        title="Delete post?"
        message={`Delete "${toDelete?.title ?? ""}"? The published version is removed too.`}
        confirmLabel="Delete"
        onConfirm={() => void confirmDelete()}
        onClose={() => setToDelete(null)}
      />
    </>
  );
}

function TaxonomyManager({ kind }: { kind: "categories" | "tags" }) {
  const { notify } = useToast();
  const list = useAsync(() => api<{ items: TaxonomyView[] }>(`/api/admin/${kind}`), [kind]);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [toDelete, setToDelete] = useState<TaxonomyView | null>(null);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || !slug.trim()) return;
    setBusy(true);
    try {
      await api(`/api/admin/${kind}`, {
        method: "POST",
        body: { name, slug, ...(kind === "categories" ? { description } : {}) },
      });
      notify(`${kind === "categories" ? "Category" : "Tag"} created`, "success");
      setName("");
      setSlug("");
      setDescription("");
      list.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!toDelete) return;
    try {
      await api(`/api/admin/${kind}/${toDelete.id}`, { method: "DELETE" });
      notify("Deleted", "success");
      setToDelete(null);
      list.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  return (
    <div className="two-col">
      <Card title={`New ${kind === "categories" ? "category" : "tag"}`}>
        <form onSubmit={create}>
          <Field label="Name" required>
            <TextInput
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setSlug(slugify(event.target.value));
              }}
              required
            />
          </Field>
          <Field label="Slug" required>
            <TextInput value={slug} onChange={(event) => setSlug(slugify(event.target.value))} required />
          </Field>
          {kind === "categories" ? (
            <Field label="Description">
              <TextArea value={description} onChange={(event) => setDescription(event.target.value)} rows={2} />
            </Field>
          ) : null}
          <div className="form-actions">
            <Button type="submit" variant="primary" disabled={busy}>
              Add
            </Button>
          </div>
        </form>
      </Card>

      <Card title={`${kind === "categories" ? "Categories" : "Tags"}`}>
        {list.loading ? <Spinner label="Loading" /> : null}
        {list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : null}
        {list.data && list.data.items.length === 0 ? <p className="muted small">None yet.</p> : null}
        <div className="stack">
          {list.data?.items.map((item) => (
            <div key={item.id} className="row" style={{ justifyContent: "space-between" }}>
              <div>
                <strong style={{ fontSize: "0.88rem" }}>{item.name}</strong>
                <div className="small muted">{item.slug}</div>
              </div>
              <IconButton label="Delete" className="is-danger" onClick={() => setToDelete(item)}>
                <Trash2 size={15} />
              </IconButton>
            </div>
          ))}
        </div>
      </Card>

      <ConfirmDialog
        open={Boolean(toDelete)}
        title="Delete?"
        message={`Delete "${toDelete?.name ?? ""}"?`}
        confirmLabel="Delete"
        onConfirm={() => void remove()}
        onClose={() => setToDelete(null)}
      />
    </div>
  );
}

function PostEditor({ id }: { id: string }) {
  const { navigate } = useRouter();
  const { notify } = useToast();
  const isNew = id === "new";
  const loaded = useAsync(
    async () => {
      if (isNew) return null;
      return api<{ post: PostView; tags: Array<{ id: string; slug: string; name: string }> }>(`/api/admin/blogs/${id}`);
    },
    [id],
  );
  const taxonomies = useAsync(
    () =>
      Promise.all([
        api<{ items: TaxonomyView[] }>("/api/admin/categories"),
        api<{ items: TaxonomyView[] }>("/api/admin/tags"),
      ]),
    [],
  );

  const [draft, setDraft] = useState<PostDraft>(blank);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [dryRunHtml, setDryRunHtml] = useState<string | null>(null);
  const [dryRunErrors, setDryRunErrors] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");

  useEffect(() => {
    if (loaded.data) setDraft(fromView(loaded.data.post, loaded.data.tags.map((tag) => tag.id)));
    else if (isNew) setDraft(blank());
  }, [loaded.data, isNew]);

  function update<K extends keyof PostDraft>(key: K, value: PostDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function onTitle(value: string) {
    setDraft((current) => {
      const next = { ...current, title: value };
      if (!current.slug || current.slug === slugify(current.title)) {
        const slug = slugify(value);
        next.slug = slug;
        next.path = `/blog/${slug}`;
      }
      return next;
    });
  }

  function onSlug(value: string) {
    const slug = slugify(value);
    setDraft((current) => ({ ...current, slug, path: `/blog/${slug}` }));
  }

  async function save(): Promise<PostView | null> {
    if (!draft.title.trim() || !draft.slug.trim()) {
      notify("Title and slug are required", "warning");
      return null;
    }
    setSaving(true);
    try {
      const body = toBody(draft);
      const result = isNew
        ? await api<{ post: PostView; publishError: string | null }>("/api/admin/blogs", { method: "POST", body })
        : await api<{ post: PostView; publishError: string | null }>(`/api/admin/blogs/${id}`, { method: "PUT", body });
      if (result.publishError) notify(`Saved, but publish failed: ${result.publishError}`, "warning");
      else notify("Post saved", "success");
      if (isNew) navigate(`/admin/blogs/${result.post.id}`);
      else setDraft(fromView(result.post, draft.tagIds));
      return result.post;
    } catch (cause) {
      notify(errorMessage(cause), "danger");
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function publish() {
    let postId = isNew ? null : id;
    if (isNew) {
      const saved = await save();
      if (!saved) return;
      postId = saved.id;
    }
    setBusy("publish");
    try {
      await api(`/api/admin/blogs/${postId}/publish`, { method: "POST" });
      notify("Post published", "success");
      const refreshed = await api<{ post: PostView; tags: Array<{ id: string }> }>(`/api/admin/blogs/${postId}`);
      setDraft(fromView(refreshed.post, refreshed.tags.map((tag) => tag.id)));
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function unpublish() {
    setBusy("unpublish");
    try {
      await api(`/api/admin/blogs/${id}/unpublish`, { method: "POST" });
      notify("Post unpublished", "success");
      const refreshed = await api<{ post: PostView; tags: Array<{ id: string }> }>(`/api/admin/blogs/${id}`);
      setDraft(fromView(refreshed.post, refreshed.tags.map((tag) => tag.id)));
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function dryRun() {
    setBusy("dry-run");
    try {
      const result = await api<{ html: string | null; warnings: string[]; errors: string[] }>(`/api/admin/blogs/${id}/dry-run`, { method: "POST" });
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
      await api(`/api/admin/blogs/${id}`, { method: "DELETE" });
      notify("Post deleted", "success");
      navigate("/admin/blogs");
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
        body: { kind: "content", prompt: aiPrompt, context: {} },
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
      notify("AI draft applied", "success");
      setAiOpen(false);
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  if (loaded.loading && !loaded.data && !isNew) return <Spinner label="Loading post" />;
  if (loaded.error) return <ErrorState message={loaded.error} onRetry={loaded.reload} />;

  const categories = taxonomies.data?.[0]?.items ?? [];
  const tags = taxonomies.data?.[1]?.items ?? [];

  return (
    <>
      <PageHeader
        title={isNew ? "New post" : draft.title || "Untitled post"}
        subtitle={isNew ? "Write or generate a blog post." : draft.path}
        actions={
          <>
            <Button icon={<ArrowLeft size={15} />} onClick={() => navigate("/admin/blogs")}>
              Back
            </Button>
            {!isNew ? (
              <Button variant="subtle" icon={<Bug size={15} />} onClick={() => void dryRun()} disabled={busy === "dry-run"}>
                {busy === "dry-run" ? "Checking…" : "Preview"}
              </Button>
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
              <TextInput value={draft.title} onChange={(event) => onTitle(event.target.value)} />
            </Field>
            <div className="form-grid">
              <Field label="Slug" required>
                <TextInput value={draft.slug} onChange={(event) => onSlug(event.target.value)} />
              </Field>
              <Field label="Path" required>
                <TextInput value={draft.path} onChange={(event) => update("path", event.target.value)} />
              </Field>
            </div>
            <Field label="Excerpt">
              <TextArea value={draft.excerpt} onChange={(event) => update("excerpt", event.target.value)} rows={2} />
            </Field>
            <Field label="HTML">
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
                rows={5}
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
                  Unpublish
                </Button>
              ) : null}
              <Button variant="subtle" icon={<Sparkles size={15} />} onClick={() => setAiOpen(true)}>
                Generate with AI
              </Button>
              {!isNew ? (
                <Button variant="danger" icon={<Trash2 size={15} />} onClick={() => setConfirmDelete(true)}>
                  Delete post
                </Button>
              ) : null}
            </div>
          </Card>

          <Card title="Organize">
            <Field label="Category">
              <Select value={draft.categoryId} onChange={(event) => update("categoryId", event.target.value)}>
                <option value="">Uncategorized</option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Tags">
              <div className="stack" style={{ maxHeight: 220, overflowY: "auto" }}>
                {tags.length === 0 ? <p className="small muted">No tags yet.</p> : null}
                {tags.map((tag) => {
                  const checked = draft.tagIds.includes(tag.id);
                  return (
                    <label key={tag.id} className="row" style={{ gap: "0.5rem", fontSize: "0.85rem" }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(event) =>
                          update(
                            "tagIds",
                            event.target.checked
                              ? [...draft.tagIds, tag.id]
                              : draft.tagIds.filter((value) => value !== tag.id),
                          )
                        }
                      />
                      {tag.name}
                    </label>
                  );
                })}
              </div>
            </Field>
            <Field label="Cover media ID" hint="Paste a media ID from the Media library.">
              <TextInput value={draft.coverMediaId} onChange={(event) => update("coverMediaId", event.target.value)} />
            </Field>
            <Toggle
              checked={draft.includeHeader}
              onChange={(value) => update("includeHeader", value)}
              label="Include default header"
            />
            <Toggle
              checked={draft.includeFooter}
              onChange={(value) => update("includeFooter", value)}
              label="Include default footer"
            />
            <Toggle
              checked={draft.allowScripts}
              onChange={(value) => update("allowScripts", value)}
              label="Allow scripts"
            />
          </Card>
        </div>
      </div>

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

      <Modal
        open={aiOpen}
        title="Generate post with AI"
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
        <Field label="What is the post about?">
          <TextArea
            value={aiPrompt}
            onChange={(event) => setAiPrompt(event.target.value)}
            rows={4}
            placeholder="A practical guide to migrating a static site to Cloudflare Workers."
          />
        </Field>
      </Modal>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete post?"
        message="This permanently deletes the post and its published version."
        confirmLabel="Delete"
        onConfirm={() => void remove()}
        onClose={() => setConfirmDelete(false)}
      />
    </>
  );
}
