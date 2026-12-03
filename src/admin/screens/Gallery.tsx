import { useEffect, useState } from "react";
import { ArrowLeft, ChevronDown, ChevronUp, Plus, RefreshCw, Save, Trash2, Wand2, Bug } from "lucide-react";
import { api, errorMessage } from "../api";
import type { GalleryView, MediaView, Paged } from "../types";
import { useAsync } from "../hooks";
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
  Select,
  Spinner,
  TextArea,
  TextInput,
  formatDate,
  useToast,
} from "../ui";

interface GalleryDraft {
  id: string | null;
  name: string;
  slug: string;
  description: string;
  layout: "grid" | "masonry" | "carousel" | "list";
  items: Array<{ mediaId: string; caption: string; sortOrder: number }>;
  updatedAt: string | null;
}

function blank(): GalleryDraft {
  return { id: null, name: "", slug: "", description: "", layout: "grid", items: [], updatedAt: null };
}

function fromView(gallery: GalleryView): GalleryDraft {
  return {
    id: gallery.id,
    name: gallery.name,
    slug: gallery.slug,
    description: gallery.description,
    layout: gallery.layout,
    items: gallery.items.map((item, index) => ({
      mediaId: item.mediaId,
      caption: item.caption,
      sortOrder: item.sortOrder ?? index,
    })),
    updatedAt: gallery.updatedAt,
  };
}

export function GalleryScreen({ id }: { id?: string }) {
  if (id) return <GalleryEditor id={id} />;
  return <GalleryList />;
}

function GalleryList() {
  const { navigate } = useRouter();
  const { notify } = useToast();
  const list = useAsync(() => api<{ items: GalleryView[] }>("/api/admin/galleries"));
  const [toDelete, setToDelete] = useState<GalleryView | null>(null);

  async function remove() {
    if (!toDelete) return;
    try {
      await api(`/api/admin/galleries/${toDelete.id}`, { method: "DELETE" });
      notify("Gallery deleted", "success");
      setToDelete(null);
      list.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  return (
    <>
      <PageHeader
        title="Galleries"
        subtitle="Image collections embedded with {{gallery:slug}}."
        actions={
          <Button variant="primary" icon={<Plus size={15} />} onClick={() => navigate("/admin/gallery/new")}>
            New gallery
          </Button>
        }
      />

      <div className="toolbar">
        <Button icon={<RefreshCw size={14} />} onClick={list.reload}>
          Refresh
        </Button>
      </div>

      {list.loading && !list.data ? <Spinner label="Loading galleries" /> : null}
      {list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : null}

      {list.data ? (
        list.data.items.length === 0 ? (
          <Card>
            <EmptyState
              title="No galleries yet"
              description="Group media into a gallery for use on pages and posts."
              action={
                <Button variant="primary" icon={<Plus size={15} />} onClick={() => navigate("/admin/gallery/new")}>
                  New gallery
                </Button>
              }
            />
          </Card>
        ) : (
          <Card className="tight">
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Slug</th>
                    <th>Layout</th>
                    <th>Items</th>
                    <th>Updated</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((gallery) => (
                    <tr key={gallery.id}>
                      <td>
                        <button
                          className="btn btn-ghost btn-sm"
                          style={{ padding: 0, fontWeight: 600, color: "var(--slate)" }}
                          onClick={() => navigate(`/admin/gallery/${gallery.id}`)}
                        >
                          {gallery.name}
                        </button>
                        <div className="small muted">{truncate(gallery.description, 60)}</div>
                      </td>
                      <td>
                        <span className="inline-code">{`{{gallery:${gallery.slug}}}`}</span>
                      </td>
                      <td className="muted small">{gallery.layout}</td>
                      <td className="muted small">{gallery.items.length}</td>
                      <td className="muted small">{formatDate(gallery.updatedAt)}</td>
                      <td>
                        <div className="row-actions">
                          <IconButton label="Edit" onClick={() => navigate(`/admin/gallery/${gallery.id}`)}>
                            <Wand2 size={15} />
                          </IconButton>
                          <IconButton label="Delete" className="is-danger" onClick={() => setToDelete(gallery)}>
                            <Trash2 size={15} />
                          </IconButton>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )
      ) : null}

      <ConfirmDialog
        open={Boolean(toDelete)}
        title="Delete gallery?"
        message={`Delete "${toDelete?.name ?? ""}"? Media files are kept.`}
        confirmLabel="Delete"
        onConfirm={() => void remove()}
        onClose={() => setToDelete(null)}
      />
    </>
  );
}

function GalleryEditor({ id }: { id: string }) {
  const { navigate } = useRouter();
  const { notify } = useToast();
  const isNew = id === "new";
  const loaded = useAsync(
    async () => {
      if (isNew) return null;
      return (await api<{ gallery: GalleryView }>(`/api/admin/galleries/${id}`)).gallery;
    },
    [id],
  );
  const media = useAsync(() => api<Paged<MediaView>>("/api/admin/media?page=1&perPage=100"), []);
  const [draft, setDraft] = useState<GalleryDraft>(blank);
  const [saving, setSaving] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dryRunHtml, setDryRunHtml] = useState<string | null>(null);
  const [dryRunErrors, setDryRunErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (loaded.data) setDraft(fromView(loaded.data));
    else if (isNew) setDraft(blank());
  }, [loaded.data, isNew]);

  const mediaById = new Map((media.data?.items ?? []).map((item) => [item.id, item]));

  function update<K extends keyof GalleryDraft>(key: K, value: GalleryDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function onName(value: string) {
    setDraft((current) => {
      const next = { ...current, name: value };
      if (!current.slug || current.slug === slugify(current.name)) next.slug = slugify(value);
      return next;
    });
  }

  function addItem(mediaId: string) {
    setDraft((current) =>
      current.items.some((item) => item.mediaId === mediaId)
        ? current
        : {
            ...current,
            items: [...current.items, { mediaId, caption: "", sortOrder: current.items.length }],
          },
    );
  }

  function move(index: number, direction: -1 | 1) {
    setDraft((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.items.length) return current;
      const items = [...current.items];
      const [item] = items.splice(index, 1);
      if (!item) return current;
      items.splice(target, 0, item);
      return { ...current, items: items.map((entry, order) => ({ ...entry, sortOrder: order })) };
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
        description: draft.description,
        layout: draft.layout,
        items: draft.items.map((item, index) => ({ ...item, sortOrder: index })),
      };
      if (isNew) {
        const result = await api<{ id: string; slug: string }>("/api/admin/galleries", { method: "POST", body });
        notify("Gallery created", "success");
        navigate(`/admin/gallery/${result.id}`);
      } else {
        await api(`/api/admin/galleries/${id}`, { method: "PUT", body });
        notify("Gallery saved", "success");
        loaded.reload();
      }
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    try {
      await api(`/api/admin/galleries/${id}`, { method: "DELETE" });
      notify("Gallery deleted", "success");
      navigate("/admin/gallery");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  async function dryRun() {
    setBusy(true);
    try {
      const result = await api<{ html: string | null; warnings: string[]; errors: string[] }>(`/api/admin/galleries/${id}/dry-run`, { method: "POST" });
      setDryRunHtml(result.html ?? null);
      setDryRunErrors([...(result.warnings ?? []), ...(result.errors ?? [])]);
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(false);
    }
  }

  if (loaded.loading && !loaded.data && !isNew) return <Spinner label="Loading gallery" />;
  if (loaded.error) return <ErrorState message={loaded.error} onRetry={loaded.reload} />;

  return (
    <>
      <PageHeader
        title={isNew ? "New gallery" : draft.name || "Untitled gallery"}
        subtitle={isNew ? "Create a gallery from uploaded media." : `{{gallery:${draft.slug}}}`}
        actions={
          <>
            <Button icon={<ArrowLeft size={15} />} onClick={() => navigate("/admin/gallery")}>
              Back
            </Button>
            <Button variant="primary" icon={<Save size={15} />} onClick={() => void save()} disabled={saving}>
              {saving ? "Saving…" : "Save"}
            </Button>
            {!isNew ? (
              <Button variant="subtle" icon={<Bug size={15} />} onClick={() => void dryRun()} disabled={busy}>
                {busy ? "Checking…" : "Preview"}
              </Button>
            ) : null}
          </>
        }
      />

      <div className="editor-grid">
        <div>
          <Card>
            <div className="form-grid">
              <Field label="Name" required>
                <TextInput value={draft.name} onChange={(event) => onName(event.target.value)} />
              </Field>
              <Field label="Slug" required>
                <TextInput value={draft.slug} onChange={(event) => update("slug", slugify(event.target.value))} />
              </Field>
            </div>
            <Field label="Description">
              <TextArea value={draft.description} onChange={(event) => update("description", event.target.value)} rows={2} />
            </Field>
            <Field label="Layout">
              <Select
                value={draft.layout}
                onChange={(event) => update("layout", event.target.value as GalleryDraft["layout"])}
              >
                <option value="grid">Grid</option>
                <option value="masonry">Masonry</option>
                <option value="carousel">Carousel</option>
                <option value="list">List</option>
              </Select>
            </Field>
          </Card>

          <Card
            title={`Items (${draft.items.length})`}
            actions={
              <Button size="sm" icon={<Plus size={14} />} onClick={() => setPickerOpen(true)}>
                Add media
              </Button>
            }
          >
            {draft.items.length === 0 ? (
              <p className="muted small">No media selected yet.</p>
            ) : (
              <div className="stack">
                {draft.items.map((item, index) => {
                  const asset = mediaById.get(item.mediaId);
                  return (
                    <div key={`${item.mediaId}-${index}`} className="row" style={{ gap: "0.75rem", alignItems: "flex-start" }}>
                      {asset ? (
                        <img
                          src={asset.thumbnailUrl}
                          alt=""
                          style={{ width: 64, height: 48, objectFit: "cover", borderRadius: 6, flex: "none" }}
                        />
                      ) : (
                        <div style={{ width: 64, height: 48, background: "#f1f5f9", borderRadius: 6, flex: "none" }} />
                      )}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="small" style={{ fontWeight: 600 }}>
                          {asset?.filename ?? truncate(item.mediaId, 18)}
                        </div>
                        <TextInput
                          value={item.caption}
                          placeholder="Caption"
                          onChange={(event) =>
                            update(
                              "items",
                              draft.items.map((entry, position) =>
                                position === index ? { ...entry, caption: event.target.value } : entry,
                              ),
                            )
                          }
                        />
                      </div>
                      <div className="row" style={{ gap: "0.15rem" }}>
                        <IconButton label="Move up" onClick={() => move(index, -1)}>
                          <ChevronUp size={15} />
                        </IconButton>
                        <IconButton label="Move down" onClick={() => move(index, 1)}>
                          <ChevronDown size={15} />
                        </IconButton>
                        <IconButton
                          label="Remove"
                          className="is-danger"
                          onClick={() => update("items", draft.items.filter((_, position) => position !== index))}
                        >
                          <Trash2 size={15} />
                        </IconButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>

        <div>
          <Card title="Details">
            <p className="small muted" style={{ marginBottom: "0.75rem" }}>Last updated {formatDate(draft.updatedAt)}</p>
            <div className="stack">
              {!isNew ? (
                <Button variant="danger" icon={<Trash2 size={15} />} onClick={() => setConfirmDelete(true)}>
                  Delete gallery
                </Button>
              ) : null}
            </div>
          </Card>
        </div>
      </div>

      <Modal open={pickerOpen} title="Select media" onClose={() => setPickerOpen(false)} wide>
        {media.loading ? <Spinner label="Loading media" /> : null}
        {media.error ? <ErrorState message={media.error} onRetry={media.reload} /> : null}
        <div className="media-grid">
          {media.data?.items.map((item) => {
            const selected = draft.items.some((entry) => entry.mediaId === item.id);
            return (
              <div
                key={item.id}
                className={`media-tile ${selected ? "is-selected" : ""}`}
                onClick={() => addItem(item.id)}
              >
                <img src={item.thumbnailUrl} alt={item.alt_text} loading="lazy" />
                <div className="media-tile-meta">{item.filename}</div>
              </div>
            );
          })}
        </div>
        {media.data && media.data.items.length === 0 ? (
          <p className="muted small">No media uploaded yet. Add images in the Media library first.</p>
        ) : null}
        <div className="form-actions">
          <Button variant="primary" onClick={() => setPickerOpen(false)}>
            Done
          </Button>
        </div>
      </Modal>

      <Modal
        open={Boolean(dryRunHtml)}
        title="Preview results"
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
                <p className="small muted">Partial render below:</p>
                <iframe title="Gallery preview" src={`data:text/html;charset=utf-8,${encodeURIComponent(dryRunHtml)}`} style={{ width: "100%", height: "50vh", border: "1px solid var(--cf-border)", borderRadius: "6px" }} />
              </div>
            ) : null}
          </div>
        ) : dryRunHtml ? (
          <div>
            <p className="small muted">No issues found. Publish should succeed.</p>
            <iframe title="Gallery preview" src={`data:text/html;charset=utf-8,${encodeURIComponent(dryRunHtml)}`} style={{ width: "100%", height: "50vh", border: 0 }} />
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete gallery?"
        message="This removes the gallery but keeps the media files."
        confirmLabel="Delete"
        onConfirm={() => void remove()}
        onClose={() => setConfirmDelete(false)}
      />
    </>
  );
}
