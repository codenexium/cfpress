import { useState, type FormEvent } from "react";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { api, errorMessage } from "../api";
import type { PluginManifestView, PluginView } from "../types";
import { useAsync } from "../hooks";
import { useRouter } from "../router";
import {
  Badge,
  Button,
  Card,
  ErrorState,
  Field,
  PageHeader,
  Select,
  Spinner,
  TextArea,
  TextInput,
  Toggle,
  formatDate,
  statusTone,
  useToast,
} from "../ui";

type AdminView =
  | { type: "none" }
  | {
      type: "schema";
      title: string;
      fields: Array<{
        name: string;
        label: string;
        type: string;
        options: string[];
        required: boolean;
      }>;
      submitEndpoint: string;
    }
  | { type: "iframe"; url: string; height: number };

export function PluginAdminScreen({ slug, subPath = "" }: { slug: string; subPath?: string }) {
  const { navigate } = useRouter();
  const { notify } = useToast();
  const plugin = useAsync(() => api<{ plugin: PluginView }>(`/api/admin/plugins/${slug}`), [slug]);
  const adminView = useAsync(() => api<{ adminView: AdminView; slug: string }>(`/api/admin/plugins/${slug}/admin-view`), [slug]);

  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!adminView.data || adminView.data.adminView.type !== "schema") return;
    const endpoint = adminView.data.adminView.submitEndpoint;
    const target = endpoint.startsWith("http")
      ? endpoint
      : endpoint.startsWith("/api/")
        ? endpoint
        : `/api/plugins/${slug}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
    setSubmitting(true);
    try {
      await api(target, { method: "POST", body: values });
      notify("Submitted", "success");
      setValues({});
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setSubmitting(false);
    }
  }

  const manifest = plugin.data?.plugin.manifest as PluginManifestView | null | undefined;

  // Build iframe URL with optional sub-path for plugin admin pages.
  const iframeUrl = adminView.data?.adminView.type === "iframe"
    ? `${adminView.data.adminView.url}${subPath ? `?path=${encodeURIComponent(subPath)}` : ""}`
    : "";

  return (
    <>
      <PageHeader
        title={plugin.data?.plugin.name ?? slug}
        subtitle="Plugin settings and admin panel."
        actions={
          <>
            <Button icon={<ArrowLeft size={15} />} onClick={() => navigate("/admin/plugins")}>
              All plugins
            </Button>
            {manifest?.sidebarMenu?.length ? (
              <Button variant="subtle" icon={<ExternalLink size={15} />} onClick={() => navigate(`/admin/plugins/${slug}`)}>
                Overview
              </Button>
            ) : null}
          </>
        }
      />

      {plugin.loading && !plugin.data ? <Spinner label="Loading plugin" /> : null}
      {plugin.error ? <ErrorState message={plugin.error} onRetry={plugin.reload} /> : null}

      {plugin.data ? (
        <Card title="Plugin">
          <div className="row" style={{ gap: "0.5rem", marginBottom: "0.5rem" }}>
            <Badge tone={statusTone(plugin.data.plugin.status)}>{plugin.data.plugin.status}</Badge>
            <Badge tone={statusTone(plugin.data.plugin.licenseStatus)}>{plugin.data.plugin.licenseStatus}</Badge>
            <span className="small muted">
              v{plugin.data.plugin.version} · installed {formatDate(plugin.data.plugin.installedAt)}
            </span>
          </div>
          <p style={{ fontSize: "0.88rem" }}>{plugin.data.plugin.description}</p>
          {manifest?.aiInstructions ? (
            <p className="small muted" style={{ marginTop: "0.5rem" }}>
              AI instructions: {manifest.aiInstructions}
            </p>
          ) : null}
          {manifest?.sidebarMenu?.length ? (
            <div className="stack" style={{ marginTop: "0.75rem", gap: "0.35rem" }}>
              <span className="small muted" style={{ fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em" }}>
                Plugin menu
              </span>
              {manifest.sidebarMenu.map((item) => (
                <Button
                  key={item.route}
                  variant="subtle"
                  size="sm"
                  onClick={() => navigate(`/admin/plugins/${slug}${item.route}`)}
                  style={{ width: "100%", textAlign: "left" }}
                >
                  {item.icon ? <span style={{ marginRight: "0.5rem" }}>{item.icon}</span> : null}
                  {item.label}
                </Button>
              ))}
            </div>
          ) : null}
        </Card>
      ) : null}

      {adminView.loading ? <Spinner label="Loading admin view" /> : null}
      {adminView.error ? (
        <Card title="Admin view">
          <p className="muted small">{adminView.error}</p>
        </Card>
      ) : null}

      {adminView.data?.adminView.type === "schema" ? (
        <Card title={adminView.data.adminView.title || "Plugin panel"}>
          <form onSubmit={submit}>
            {adminView.data.adminView.fields.map((field) => {
              const value = values[field.name];
              if (field.type === "checkbox") {
                return (
                  <Toggle
                    key={field.name}
                    checked={Boolean(value)}
                    onChange={(checked) => setValues((current) => ({ ...current, [field.name]: checked }))}
                    label={field.label}
                  />
                );
              }
              if (field.type === "textarea") {
                return (
                  <Field key={field.name} label={field.label} required={field.required}>
                    <TextArea
                      value={String(value ?? "")}
                      onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))}
                      rows={3}
                    />
                  </Field>
                );
              }
              if (field.type === "select") {
                return (
                  <Field key={field.name} label={field.label} required={field.required}>
                    <Select
                      value={String(value ?? "")}
                      onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))}
                    >
                      <option value="">Select…</option>
                      {field.options.map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </Select>
                  </Field>
                );
              }
              return (
                <Field key={field.name} label={field.label} required={field.required}>
                  <TextInput
                    type={field.type === "number" ? "number" : field.type === "email" ? "email" : field.type === "url" ? "url" : "text"}
                    value={String(value ?? "")}
                    onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))}
                    required={field.required}
                  />
                </Field>
              );
            })}
            <div className="form-actions">
              <Button type="submit" variant="primary" disabled={submitting}>
                {submitting ? "Submitting…" : "Submit"}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      {adminView.data?.adminView.type === "iframe" && iframeUrl ? (
        <Card title="Plugin panel">
          <iframe
            title="Plugin panel"
            src={iframeUrl}
            style={{ width: "100%", height: adminView.data.adminView.height || 720, border: "1px solid var(--border)", borderRadius: 8 }}
            sandbox="allow-scripts allow-forms allow-same-origin allow-modals allow-downloads"
          />
        </Card>
      ) : null}

      {adminView.data?.adminView.type === "none" && !manifest?.sidebarMenu?.length ? (
        <Card>
          <EmptyStatePlugin />
        </Card>
      ) : null}

      {manifest ? (
        <Card title="Manifest">
          <pre className="plugin-manifest-pre">{JSON.stringify(manifest, null, 2)}</pre>
        </Card>
      ) : null}
    </>
  );
}

function EmptyStatePlugin() {
  return (
    <div style={{ padding: "2rem", textAlign: "center", color: "var(--cf-muted)" }}>
      <p>No admin UI configured for this plugin.</p>
    </div>
  );
}
