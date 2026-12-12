import { useState, type FormEvent } from "react";
import { ArrowLeft } from "lucide-react";
import { api, errorMessage } from "../api";
import type { PluginView } from "../types";
import { useAsync } from "../hooks";
import { useRouter } from "../router";
import {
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

  // Build iframe URL with optional sub-path for plugin admin pages.
  const iframeUrl = adminView.data?.adminView.type === "iframe"
    ? `${adminView.data.adminView.url}${subPath ? `?path=${encodeURIComponent(subPath)}` : ""}`
    : "";

  // An iframe admin view is the plugin's own page. Render it directly, without
  // wrapper cards, so the plugin panel fills the content area like a native
  // admin screen. Manifest and metadata live in the plugin list dialog.
  if (adminView.data?.adminView.type === "iframe" && iframeUrl) {
    return (
      <iframe
        className="plugin-panel-native"
        title={plugin.data?.plugin.name ? `${plugin.data.plugin.name} panel` : "Plugin panel"}
        src={iframeUrl}
        sandbox="allow-scripts allow-forms allow-same-origin allow-modals allow-downloads"
      />
    );
  }

  return (
    <>
      <PageHeader
        title={plugin.data?.plugin.name ?? slug}
        subtitle="Plugin settings and admin panel."
        actions={
          <Button icon={<ArrowLeft size={15} />} onClick={() => navigate("/admin/plugins")}>
            All plugins
          </Button>
        }
      />

      {plugin.loading && !plugin.data ? <Spinner label="Loading plugin" /> : null}
      {plugin.error ? <ErrorState message={plugin.error} onRetry={plugin.reload} /> : null}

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

      {adminView.data?.adminView.type === "none" ? (
        <Card>
          <EmptyStatePlugin />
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
