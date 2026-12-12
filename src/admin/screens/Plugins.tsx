import { useRef, useState, type ChangeEvent } from "react";
import { Bot, Eye, FileJson, KeyRound, Plus, Power, RefreshCw, Sparkles, Trash2, Upload } from "lucide-react";
import { api, apiSensitive, errorMessage } from "../api";
import type { AiGenerationResult, PluginView } from "../types";
import { useAsync } from "../hooks";
import { useRouter } from "../router";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  Modal,
  PageHeader,
  Spinner,
  TextArea,
  TextInput,
  Toggle,
  formatDate,
  statusTone,
  useToast,
} from "../ui";

export function PluginsScreen() {
  const { navigate } = useRouter();
  const { notify } = useToast();
  const list = useAsync(() => api<{ items: PluginView[] }>("/api/admin/plugins"));

  const fileInput = useRef<HTMLInputElement>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [licenseKey, setLicenseKey] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [installing, setInstalling] = useState(false);

  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiInstall, setAiInstall] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);

  const [licenseTarget, setLicenseTarget] = useState<PluginView | null>(null);
  const [licenseValue, setLicenseValue] = useState("");
  const [licenseBusy, setLicenseBusy] = useState(false);

  const [detail, setDetail] = useState<PluginView | null>(null);
  const [manifestTarget, setManifestTarget] = useState<PluginView | null>(null);
  const [toDelete, setToDelete] = useState<PluginView | null>(null);
  const [purge, setPurge] = useState(false);

  function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) setSelectedFile(file);
  }

  async function installUpload() {
    if (!selectedFile) {
      notify("Choose a .zip or .json plugin file", "warning");
      return;
    }
    setInstalling(true);
    try {
      const isZip = selectedFile.name.toLowerCase().endsWith(".zip");
      const query = licenseKey ? `?licenseKey=${encodeURIComponent(licenseKey)}` : "";
      const result = await apiSensitive<{ slug: string; version: string; licenseStatus: string }>(
        `/api/admin/plugins/upload${query}`,
        {
          method: "POST",
          raw: selectedFile,
          headers: { "content-type": isZip ? "application/zip" : "application/json" },
        },
      );
      notify(`Installed ${result.slug} v${result.version}`, "success");
      setUploadOpen(false);
      setSelectedFile(null);
      setLicenseKey("");
      list.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setInstalling(false);
    }
  }

  async function generatePlugin() {
    if (!aiPrompt.trim()) return;
    setAiBusy(true);
    try {
      const result = await api<AiGenerationResult>("/api/admin/ai/generate", {
        method: "POST",
        body: {
          kind: "plugin",
          prompt: aiPrompt,
          context: { ...(aiInstall ? { install: true } : {}), ...(licenseKey ? { licenseKey } : {}) },
        },
      });
      const manifest = result.result as { slug?: string; version?: string };
      if (aiInstall) {
        notify(`Generated and installed ${manifest.slug ?? "plugin"}`, "success");
        setAiOpen(false);
        list.reload();
      } else {
        notify("Plugin manifest generated. Review it in AI Builder's recent generations.", "success");
        setAiOpen(false);
        navigate("/admin/ai");
      }
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setAiBusy(false);
    }
  }

  async function toggleStatus(plugin: PluginView) {
    try {
      const status = plugin.status === "active" ? "disabled" : "active";
      await api(`/api/admin/plugins/${plugin.slug}/status`, { method: "PATCH", body: { status } });
      notify(`${plugin.name} ${status}`, "success");
      list.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  async function applyLicense() {
    if (!licenseTarget) return;
    setLicenseBusy(true);
    try {
      const result = await api<{ status: string; valid: boolean }>(`/api/admin/plugins/${licenseTarget.slug}/license`, {
        method: "POST",
        body: { licenseKey: licenseValue },
      });
      notify(result.valid ? "License verified" : `License status: ${result.status}`, result.valid ? "success" : "warning");
      setLicenseTarget(null);
      setLicenseValue("");
      list.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setLicenseBusy(false);
    }
  }

  async function remove() {
    if (!toDelete) return;
    try {
      await apiSensitive(`/api/admin/plugins/${toDelete.slug}${purge ? "?purge=true" : ""}`, { method: "DELETE" });
      notify(purge ? "Plugin and its data deleted" : "Plugin uninstalled", "success");
      setToDelete(null);
      setPurge(false);
      list.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  return (
    <>
      <PageHeader
        title="Plugins"
        subtitle="Install declarative plugins with scoped D1 tables, endpoints, shortcodes, and admin views."
        actions={
          <>
            <Button icon={<Upload size={15} />} onClick={() => setUploadOpen(true)}>
              Upload plugin
            </Button>
            <Button variant="primary" icon={<Sparkles size={15} />} onClick={() => setAiOpen(true)}>
              Generate with AI
            </Button>
          </>
        }
      />
      <input ref={fileInput} type="file" accept=".zip,.json" hidden onChange={onFile} />

      <div className="toolbar">
        <Button icon={<RefreshCw size={14} />} onClick={list.reload}>
          Refresh
        </Button>
      </div>

      {list.loading && !list.data ? <Spinner label="Loading plugins" /> : null}
      {list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : null}

      {list.data ? (
        list.data.items.length === 0 ? (
          <Card>
            <EmptyState
              title="No plugins installed"
              description="Upload a plugin package, or generate one with AI."
              action={
                <Button variant="primary" icon={<Upload size={15} />} onClick={() => setUploadOpen(true)}>
                  Upload plugin
                </Button>
              }
            />
          </Card>
        ) : (
          <div className="stack">
            {list.data.items.map((plugin) => (
              <Card key={plugin.id}>
                <div className="plugin-row">
                  <div className="plugin-row-main">
                    <div className="row" style={{ gap: "0.5rem", marginBottom: "0.25rem" }}>
                      <strong style={{ fontSize: "1.02rem" }}>{plugin.name}</strong>
                      <Badge tone={statusTone(plugin.status)}>{plugin.status}</Badge>
                      <Badge tone={statusTone(plugin.licenseStatus)}>{plugin.licenseStatus}</Badge>
                    </div>
                    <div className="small muted">
                      {plugin.slug} · v{plugin.version} · {plugin.author || "Unknown author"} · installed{" "}
                      {formatDate(plugin.installedAt)}
                    </div>
                    <p style={{ fontSize: "0.85rem", marginTop: "0.5rem" }}>{plugin.description}</p>
                    {plugin.manifest?.sidebarMenu?.length ? (
                      <div className="small muted" style={{ marginTop: "0.35rem" }}>
                        Menu: {plugin.manifest.sidebarMenu.map((item) => item.label).join(", ")}
                      </div>
                    ) : null}
                  </div>
                  <div className="plugin-row-actions">
                    <IconButton label={plugin.status === "active" ? "Disable" : "Enable"} onClick={() => void toggleStatus(plugin)}>
                      <Power size={15} />
                    </IconButton>
                    <IconButton label="License" onClick={() => setLicenseTarget(plugin)}>
                      <KeyRound size={15} />
                    </IconButton>
                    <IconButton label="Details" onClick={() => setDetail(plugin)}>
                      <Eye size={15} />
                    </IconButton>
                    <IconButton label="Manifest" onClick={() => setManifestTarget(plugin)}>
                      <FileJson size={15} />
                    </IconButton>
                    <IconButton
                      label="Delete"
                      className="is-danger"
                      onClick={() => {
                        setPurge(false);
                        setToDelete(plugin);
                      }}
                    >
                      <Trash2 size={15} />
                    </IconButton>
                  </div>
                </div>
                {plugin.manifest?.adminView && plugin.manifest.adminView.type !== "none" ? (
                  <div className="form-actions" style={{ marginTop: "0.85rem" }}>
                    <Button size="sm" onClick={() => navigate(`/admin/plugins/${plugin.slug}`)}>
                      Open plugin panel
                    </Button>
                  </div>
                ) : null}
              </Card>
            ))}
          </div>
        )
      ) : null}

      <Modal
        open={uploadOpen}
        title="Upload plugin"
        onClose={() => setUploadOpen(false)}
        footer={
          <>
            <Button onClick={() => setUploadOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void installUpload()} disabled={installing || !selectedFile}>
              {installing ? "Installing…" : "Install"}
            </Button>
          </>
        }
      >
        <div className="drop-zone" onClick={() => fileInput.current?.click()}>
          <Upload size={22} />
          <p style={{ marginTop: "0.5rem" }}>
            {selectedFile ? selectedFile.name : "Choose a .zip package or plugin .json manifest"}
          </p>
        </div>
        <Field label="License key" hint="Required for marketplace plugins that enforce licensing.">
          <TextInput value={licenseKey} onChange={(event) => setLicenseKey(event.target.value)} placeholder="Optional" />
        </Field>
        <p className="small muted">
          ZIP packages must contain <span className="inline-code">cfpress-plugin.json</span> at the root. Max 5 MB,
          15 MB expanded.
        </p>
      </Modal>

      <Modal
        open={aiOpen}
        title="Generate plugin with AI"
        onClose={() => setAiOpen(false)}
        footer={
          <>
            <Button onClick={() => setAiOpen(false)}>Cancel</Button>
            <Button variant="primary" icon={<Sparkles size={15} />} onClick={() => void generatePlugin()} disabled={aiBusy}>
              {aiBusy ? "Generating…" : "Generate"}
            </Button>
          </>
        }
      >
        <Field label="Describe the plugin" hint="Describe tables, endpoints, shortcodes, and the admin panel.">
          <TextArea
            value={aiPrompt}
            onChange={(event) => setAiPrompt(event.target.value)}
            rows={5}
            placeholder="A testimonials plugin with a form to collect quotes, a shortcode to render them, and an admin list."
          />
        </Field>
        <Toggle checked={aiInstall} onChange={setAiInstall} label="Install immediately" hint="Validates SQL and creates plugin tables." />
        <Field label="License key">
          <TextInput value={licenseKey} onChange={(event) => setLicenseKey(event.target.value)} placeholder="Optional" />
        </Field>
      </Modal>

      <Modal
        open={Boolean(licenseTarget)}
        title={`License · ${licenseTarget?.name ?? ""}`}
        onClose={() => setLicenseTarget(null)}
        footer={
          <>
            <Button onClick={() => setLicenseTarget(null)}>Cancel</Button>
            <Button variant="primary" onClick={() => void applyLicense()} disabled={licenseBusy}>
              {licenseBusy ? "Verifying…" : "Verify license"}
            </Button>
          </>
        }
      >
        <Field label="License key">
          <TextInput
            value={licenseValue}
            onChange={(event) => setLicenseValue(event.target.value)}
            placeholder="Enter license key"
          />
        </Field>
        <p className="small muted">Verified against {`/api/v1/licenses/verify`} on the marketplace host.</p>
      </Modal>

      <Modal open={Boolean(detail)} title={`Plugin details · ${detail?.name ?? ""}`} onClose={() => setDetail(null)} wide>
        {detail ? (
          <>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
                gap: "0.75rem 1.25rem",
                marginBottom: "1rem",
              }}
            >
              <div>
                <div className="small muted">Slug</div>
                <div className="inline-code">{detail.slug}</div>
              </div>
              <div>
                <div className="small muted">Version</div>
                <div>v{detail.version}</div>
              </div>
              <div>
                <div className="small muted">Author</div>
                <div>{detail.author || "Unknown author"}</div>
              </div>
              <div>
                <div className="small muted">Installed</div>
                <div>{formatDate(detail.installedAt)}</div>
              </div>
              <div>
                <div className="small muted">Status</div>
                <Badge tone={statusTone(detail.status)}>{detail.status}</Badge>
              </div>
              <div>
                <div className="small muted">License</div>
                <Badge tone={statusTone(detail.licenseStatus)}>{detail.licenseStatus}</Badge>
              </div>
              <div>
                <div className="small muted">Admin view</div>
                <div>{detail.manifest?.adminView?.type ?? "none"}</div>
              </div>
              <div>
                <div className="small muted">Shortcodes</div>
                <div>{detail.manifest?.shortcodes?.length ?? 0}</div>
              </div>
            </div>
            <p style={{ fontSize: "0.88rem" }}>{detail.description}</p>
            {detail.manifest?.sidebarMenu?.length ? (
              <p className="small muted" style={{ marginTop: "0.35rem" }}>
                Sidebar menu: {detail.manifest.sidebarMenu.map((item) => item.label).join(", ")}
              </p>
            ) : null}
            <h3 style={{ fontSize: "0.92rem", margin: "1rem 0 0.5rem" }}>Manifest</h3>
            {detail.manifest ? (
              <pre className="plugin-manifest-pre">{JSON.stringify(detail.manifest, null, 2)}</pre>
            ) : (
              <p className="muted small">No manifest stored.</p>
            )}
          </>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(manifestTarget)}
        title={`Manifest · ${manifestTarget?.slug ?? ""}`}
        onClose={() => setManifestTarget(null)}
        wide
      >
        {manifestTarget?.manifest ? (
          <pre className="plugin-manifest-pre">{JSON.stringify(manifestTarget.manifest, null, 2)}</pre>
        ) : (
          <p className="muted small">No manifest stored.</p>
        )}
      </Modal>

      <Modal
        open={Boolean(toDelete)}
        title="Uninstall plugin?"
        onClose={() => setToDelete(null)}
        footer={
          <>
            <Button onClick={() => setToDelete(null)}>Cancel</Button>
            <Button variant="danger" onClick={() => void remove()}>
              {purge ? "Delete with data" : "Uninstall"}
            </Button>
          </>
        }
      >
        <p>
          Uninstall <strong>{toDelete?.name}</strong>? Plugin tables are kept by default so data survives reinstall.
        </p>
        <Toggle
          checked={purge}
          onChange={setPurge}
          label="Also drop plugin tables"
          hint="Permanently deletes all plg_* tables owned by this plugin."
        />
      </Modal>
    </>
  );
}

export function PluginPanelPlaceholder() {
  return (
    <Card>
      <EmptyState title="Plugin panel" description="Open this panel from the plugin list." />
    </Card>
  );
}

export const PLUGIN_ADMIN_ICON = Bot;
export const PLUGIN_ADD_ICON = Plus;
