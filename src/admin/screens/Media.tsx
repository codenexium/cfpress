import { useRef, useState, type ChangeEvent } from "react";
import { Image as ImageIcon, Pencil, RefreshCw, Search, Sparkles, Trash2, Upload } from "lucide-react";
import { api, errorMessage } from "../api";
import type { AiGenerationResult, MediaView, Paged } from "../types";
import { useAsync, useDebounced } from "../hooks";
import { downscaleToWebp, loadImageSize, makeThumbnail, readFileAsDataUrl, slugify } from "../utils";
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
  formatBytes,
  useToast,
} from "../ui";

interface PendingUpload {
  dataUrl: string;
  thumbnailDataUrl: string;
  width: number;
  height: number;
  originalName: string;
  slug: string;
  altText: string;
  aiDescription: string;
  aiSuggested: boolean;
}

export function MediaScreen() {
  const { notify } = useToast();
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const debounced = useDebounced(query);
  const list = useAsync(
    () => api<Paged<MediaView>>(`/api/admin/media?page=${page}&perPage=24&q=${encodeURIComponent(debounced)}`),
    [page, debounced],
  );

  const fileInput = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<PendingUpload | null>(null);
  const [uploading, setUploading] = useState(false);
  const [editing, setEditing] = useState<MediaView | null>(null);
  const [editForm, setEditForm] = useState({ filename: "", altText: "", aiDescription: "" });
  const [toDelete, setToDelete] = useState<MediaView | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [importUrl, setImportUrl] = useState("");
  const [importing, setImporting] = useState(false);
  const [importProvider, setImportProvider] = useState<"unsplash" | "pexels" | "pixabay">("unsplash");
  const [importQuery, setImportQuery] = useState("");
  const [importLimit, setImportLimit] = useState(6);

  async function pickFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      notify("Choose an image file", "warning");
      return;
    }
    try {
      const original = await readFileAsDataUrl(file);
      const { width, height } = await loadImageSize(original);
      const dataUrl = await downscaleToWebp(original, 2000, 0.9);
      const thumbnailDataUrl = await makeThumbnail(dataUrl, 480);
      const base = file.name.replace(/\.[^.]+$/, "");
      setPending({
        dataUrl,
        thumbnailDataUrl,
        width,
        height,
        originalName: file.name,
        slug: slugify(base) || `image-${Date.now()}`,
        altText: "",
        aiDescription: "",
        aiSuggested: false,
      });
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  async function upload() {
    if (!pending) return;
    setUploading(true);
    try {
      await api("/api/admin/media", {
        method: "POST",
        body: {
          slug: pending.slug,
          metadata: {
            filename: pending.originalName,
            width: pending.width,
            height: pending.height,
            altText: pending.altText || pending.originalName,
            aiDescription: pending.aiDescription,
          },
          dataUrl: pending.dataUrl,
          thumbnailDataUrl: pending.thumbnailDataUrl,
        },
      });
      notify("Media uploaded", "success");
      setPending(null);
      list.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setUploading(false);
    }
  }

  async function importFromUrl() {
    if (!importUrl.trim()) return;
    setImporting(true);
    try {
      const response = await fetch(importUrl);
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.startsWith("image/")) {
        throw new Error("URL does not point to an image");
      }
      const arrayBuffer = await response.arrayBuffer();
      const bytes = new Uint8Array(arrayBuffer);
      let binary = "";
      const chunkSize = 8192;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
      }
      const base64 = btoa(binary);
      const dataUrl = `data:${contentType};base64,${base64}`;
      const { width, height } = await loadImageSize(dataUrl);
      const webpDataUrl = await downscaleToWebp(dataUrl, 2000, 0.9);
      const thumbnailDataUrl = await makeThumbnail(webpDataUrl, 480);
      const urlObj = new URL(importUrl);
      const base = urlObj.pathname.split("/").pop() || "imported-image";
      const slug = slugify(base) || `image-${Date.now()}`;
      setPending({
        dataUrl: webpDataUrl,
        thumbnailDataUrl,
        width,
        height,
        originalName: base,
        slug,
        altText: "",
        aiDescription: "",
        aiSuggested: false,
      });
      setImportUrl("");
      notify("Image imported from URL", "success");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setImporting(false);
    }
  }

  async function importFromProvider() {
    if (!importQuery.trim()) return;
    setImporting(true);
    try {
      const result = await api<{
        provider: string;
        query: string;
        imported: number;
        items: Array<{ id: string; slug: string; url: string; alt: string }>;
        errors: string[];
      }>("/api/admin/media/import", {
        method: "POST",
        body: { provider: importProvider, query: importQuery.trim(), limit: importLimit },
      });
      notify(`Imported ${result.imported} image${result.imported === 1 ? "" : "s"} from ${importProvider}.`, "success");
      for (const error of result.errors ?? []) notify(error, "warning");
      setImportQuery("");
      list.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setImporting(false);
    }
  }

  async function generateAiImage() {
    if (!aiPrompt.trim()) return;
    setAiBusy(true);
    try {
      const result = await api<AiGenerationResult>("/api/admin/ai/generate", {
        method: "POST",
        body: { kind: "image", prompt: aiPrompt.trim(), context: {} },
      });
      const dataUrl = String((result.result as Record<string, unknown>).dataUrl ?? "");
      if (!dataUrl) throw new Error("No image data returned");
      const { width, height } = await loadImageSize(dataUrl);
      const webpDataUrl = await downscaleToWebp(dataUrl, 2000, 0.9);
      const thumbnailDataUrl = await makeThumbnail(webpDataUrl, 480);
      const slug = slugify(`ai-image-${Date.now()}`);
      setPending({
        dataUrl: webpDataUrl,
        thumbnailDataUrl,
        width,
        height,
        originalName: "ai-image.png",
        slug,
        altText: aiPrompt.trim().slice(0, 200),
        aiDescription: `Generated by AI: ${aiPrompt.trim()}`,
        aiSuggested: false,
      });
      setAiPrompt("");
      notify("AI image generated", "success");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setAiBusy(false);
    }
  }

  async function suggestAlt() {
    if (!pending) return;
    setAiBusy(true);
    try {
      const result = await api<AiGenerationResult>("/api/admin/ai/generate", {
        method: "POST",
        body: {
          kind: "alt-text",
          prompt: `Write concise alt text and a short description for an image named "${pending.originalName}".`,
          context: {},
        },
      });
      const artifact = result.result as { altText?: string; aiDescription?: string };
      setPending((current) =>
        current
          ? {
              ...current,
              altText: artifact.altText ?? current.altText,
              aiDescription: artifact.aiDescription ?? current.aiDescription,
              aiSuggested: true,
            }
          : current,
      );
      notify("AI alt text applied", "success");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setAiBusy(false);
    }
  }

  function openEdit(item: MediaView) {
    setEditing(item);
    setEditForm({ filename: item.filename, altText: item.alt_text, aiDescription: item.ai_description });
  }

  async function saveEdit() {
    if (!editing) return;
    try {
      await api(`/api/admin/media/${editing.id}`, {
        method: "PATCH",
        body: {
          filename: editForm.filename,
          altText: editForm.altText,
          aiDescription: editForm.aiDescription,
        },
      });
      notify("Media updated", "success");
      setEditing(null);
      list.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  async function remove() {
    if (!toDelete) return;
    try {
      await api(`/api/admin/media/${toDelete.id}`, { method: "DELETE" });
      notify("Media deleted", "success");
      setToDelete(null);
      list.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  return (
    <>
      <PageHeader
        title="Media"
        subtitle="Images are stored in KV and served from /media with immutable caching."
        actions={
          <Button variant="primary" icon={<Upload size={15} />} onClick={() => fileInput.current?.click()}>
            Upload image
          </Button>
        }
      />
      <input ref={fileInput} type="file" accept="image/*" hidden onChange={(event) => void pickFile(event)} />

      <div className="toolbar">
        <TextInput
          className="search"
          placeholder="Search media…"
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

      <Card>
        <Field label="Import image from URL" hint="Paste a direct image URL (e.g. Unsplash, Pexels, Pixabay direct link)">
          <TextInput
            value={importUrl}
            onChange={(event) => setImportUrl(event.target.value)}
            placeholder="https://example.com/image.jpg"
          />
        </Field>
        <Button
          variant="primary"
          onClick={() => void importFromUrl()}
          disabled={importing || !importUrl.trim()}
        >
          {importing ? "Importing…" : "Import from URL"}
        </Button>
      </Card>

      <Card>
        <Field label="Import from image provider" hint="Search Unsplash, Pexels, or Pixabay and import photos into your media library.">
          <div className="row" style={{ gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
            <Select
              value={importProvider}
              onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                setImportProvider(event.target.value as "unsplash" | "pexels" | "pixabay")}
            >
              <option value="unsplash">Unsplash</option>
              <option value="pexels">Pexels</option>
              <option value="pixabay">Pixabay</option>
            </Select>
            <TextInput
              value={importQuery}
              onChange={(event) => setImportQuery(event.target.value)}
              placeholder="e.g. mountains, bakery, office"
              style={{ flex: 1 }}
            />
            <Select value={String(importLimit)} onChange={(event: ChangeEvent<HTMLSelectElement>) => setImportLimit(Number(event.target.value))}>
              <option value="3">3 images</option>
              <option value="6">6 images</option>
              <option value="12">12 images</option>
              <option value="24">24 images</option>
            </Select>
            <Button
              variant="primary"
              icon={<Search size={14} />}
              onClick={() => void importFromProvider()}
              disabled={importing || !importQuery.trim()}
            >
              {importing ? "Importing…" : "Import"}
            </Button>
          </div>
          <p className="small muted">Requires the provider API key configured in Settings → API keys → Image provider keys.</p>
        </Field>
      </Card>

      <Card>
        <Field label="Generate image with AI" hint="Describe the image you want. Requires Workers AI binding in Settings → AI.">
          <TextInput
            value={aiPrompt}
            onChange={(event) => setAiPrompt(event.target.value)}
            placeholder="A cinematic landscape of mountains at sunset, photorealistic"
          />
        </Field>
        <Button
          variant="primary"
          icon={<Sparkles size={14} />}
          onClick={() => void generateAiImage()}
          disabled={aiBusy || !aiPrompt.trim()}
        >
          {aiBusy ? "Generating…" : "Generate with AI"}
        </Button>
      </Card>

      {list.loading && !list.data ? <Spinner label="Loading media" /> : null}
      {list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : null}

      {list.data ? (
        list.data.items.length === 0 ? (
          <Card>
            <EmptyState
              title="No media yet"
              description="Upload images to use in pages, posts, and galleries."
              action={
                <Button variant="primary" icon={<Upload size={15} />} onClick={() => fileInput.current?.click()}>
                  Upload image
                </Button>
              }
            />
          </Card>
        ) : (
          <Card className="tight">
            <div className="card-body">
              <div className="media-grid">
                {list.data.items.map((item) => (
                  <div key={item.id} className="media-tile" style={{ cursor: "default" }}>
                    <a href={item.url} target="_blank" rel="noreferrer">
                      <img src={item.thumbnailUrl} alt={item.alt_text} loading="lazy" />
                    </a>
                    <div className="media-tile-meta" title={item.filename}>
                      {item.filename}
                      <div className="small muted">
                        {item.width}×{item.height} · {formatBytes(item.size_bytes)}
                      </div>
                      <div className="row" style={{ marginTop: "0.3rem", gap: "0.15rem" }}>
                        <IconButton label="Edit" onClick={() => openEdit(item)}>
                          <Pencil size={14} />
                        </IconButton>
                        <IconButton label="Copy URL" onClick={() => void copy(item.url)}>
                          <ImageIcon size={14} />
                        </IconButton>
                        <IconButton label="Delete" className="is-danger" onClick={() => setToDelete(item)}>
                          <Trash2 size={14} />
                        </IconButton>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <Pagination page={list.data.page} totalPages={list.data.totalPages} onPage={setPage} />
          </Card>
        )
      ) : null}

      <Modal
        open={Boolean(pending)}
        title="Upload image"
        onClose={() => setPending(null)}
        footer={
          <>
            <Button onClick={() => setPending(null)}>Cancel</Button>
            <Button variant="primary" onClick={() => void upload()} disabled={uploading || !pending?.slug}>
              {uploading ? "Uploading…" : "Upload"}
            </Button>
          </>
        }
      >
        {pending ? (
          <>
            <img
              src={pending.thumbnailDataUrl}
              alt=""
              style={{ width: "100%", maxHeight: 240, objectFit: "contain", background: "#f1f5f9", borderRadius: 8 }}
            />
            <div className="small muted" style={{ margin: "0.5rem 0 1rem" }}>
              {pending.originalName} · {pending.width}×{pending.height}
            </div>
            <Field label="Slug" required hint="Served at /media/<slug>.webp">
              <TextInput
                value={pending.slug}
                onChange={(event) => setPending({ ...pending, slug: slugify(event.target.value) })}
              />
            </Field>
            <Field label="Alt text" required>
              <TextInput
                value={pending.altText}
                onChange={(event) => setPending({ ...pending, altText: event.target.value })}
                placeholder="Describe the image for accessibility and SEO"
              />
            </Field>
            <Field label="AI description">
              <TextArea
                value={pending.aiDescription}
                onChange={(event) => setPending({ ...pending, aiDescription: event.target.value })}
                rows={2}
              />
            </Field>
            <Button variant="subtle" icon={<Sparkles size={15} />} onClick={() => void suggestAlt()} disabled={aiBusy}>
              {aiBusy ? "Generating…" : "Suggest with AI"}
            </Button>
          </>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(editing)}
        title="Edit media"
        onClose={() => setEditing(null)}
        footer={
          <>
            <Button onClick={() => setEditing(null)}>Cancel</Button>
            <Button variant="primary" onClick={() => void saveEdit()}>
              Save
            </Button>
          </>
        }
      >
        <Field label="Filename">
          <TextInput
            value={editForm.filename}
            onChange={(event) => setEditForm({ ...editForm, filename: event.target.value })}
          />
        </Field>
        <Field label="Alt text">
          <TextInput
            value={editForm.altText}
            onChange={(event) => setEditForm({ ...editForm, altText: event.target.value })}
          />
        </Field>
        <Field label="AI description">
          <TextArea
            value={editForm.aiDescription}
            onChange={(event) => setEditForm({ ...editForm, aiDescription: event.target.value })}
            rows={2}
          />
        </Field>
      </Modal>

      <ConfirmDialog
        open={Boolean(toDelete)}
        title="Delete media?"
        message={`Delete "${toDelete?.filename ?? ""}"? It will be removed from all galleries.`}
        confirmLabel="Delete"
        onConfirm={() => void remove()}
        onClose={() => setToDelete(null)}
      />
    </>
  );
}

function copy(value: string) {
  return navigator.clipboard?.writeText(new URL(value, window.location.origin).toString()) ?? Promise.resolve();
}
