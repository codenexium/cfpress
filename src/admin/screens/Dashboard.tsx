import { useState, type FormEvent } from "react";
import { ArrowRight, Plus, Sparkles } from "lucide-react";
import { api, errorMessage } from "../api";
import type { AiGenerationResult, DashboardData } from "../types";
import { useAsync } from "../hooks";
import { useRouter } from "../router";
import { Button, Card, ErrorState, PageHeader, Spinner, StatCard, TextArea, formatDate, statusTone, Badge, useToast } from "../ui";

export function DashboardScreen() {
  const { navigate } = useRouter();
  const { notify } = useToast();
  const dashboard = useAsync(() => api<DashboardData>("/api/admin/dashboard"));
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);

  async function generatePage(event: FormEvent) {
    event.preventDefault();
    if (!prompt.trim()) return;
    setBusy(true);
    try {
      const result = await api<AiGenerationResult>("/api/admin/ai/generate", {
        method: "POST",
        body: { kind: "page", prompt, context: { create: true } },
      });
      const created = result.created as { id?: string } | null;
      notify("Draft page generated", "success");
      setPrompt("");
      if (created?.id) navigate(`/admin/pages/${created.id}`);
      else navigate("/admin/pages");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(false);
    }
  }

  if (dashboard.loading && !dashboard.data) return <Spinner label="Loading dashboard" />;
  if (dashboard.error) return <ErrorState message={dashboard.error} onRetry={dashboard.reload} />;
  if (!dashboard.data) return null;

  const { stats, activity, updates, site } = dashboard.data;
  const latestUpdate = updates[0];

  return (
    <>
      <PageHeader
        title={`Welcome back to ${site.name}`}
        subtitle={site.tagline || "Manage pages, components, media, plugins, and AI generation."}
        actions={
          <>
            <Button icon={<Plus size={15} />} onClick={() => navigate("/admin/pages/new")}>
              New page
            </Button>
            <Button variant="primary" icon={<Sparkles size={15} />} onClick={() => navigate("/admin/ai")}>
              AI Builder
            </Button>
          </>
        }
      />

      <div className="grid-stats">
        <StatCard label="Pages" value={stats.pages} hint={`${stats.drafts} drafts`} />
        <StatCard label="Blog posts" value={stats.posts} />
        <StatCard label="Components" value={stats.components} />
        <StatCard label="Media" value={stats.media} />
        <StatCard label="Active plugins" value={stats.activePlugins} />
        <StatCard label="Users" value={stats.users} />
      </div>

      {latestUpdate ? (
        <div className="callout callout-info">
          Last update <strong>{latestUpdate.fromVersion} → {latestUpdate.toVersion}</strong>{" "}
          <Badge tone={statusTone(latestUpdate.status)}>{latestUpdate.status}</Badge>{" "}
          <span className="muted small">on {formatDate(latestUpdate.createdAt)}</span>{" "}
          <button className="btn btn-sm btn-ghost" onClick={() => navigate("/admin/settings/updates")}>
            Open updates <ArrowRight size={13} />
          </button>
        </div>
      ) : null}

      <div className="two-col">
        <Card title="Generate a page with AI" description="Describe the page you want. CFPress creates a draft you can preview and publish.">
          <form onSubmit={generatePage}>
            <TextArea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="A landing page for a boutique design studio in Lisbon, with services, process, and a contact CTA."
              rows={4}
            />
            <div className="form-actions">
              <Button type="submit" variant="primary" icon={<Sparkles size={15} />} disabled={busy || !prompt.trim()}>
                {busy ? "Generating…" : "Generate draft"}
              </Button>
            </div>
          </form>
        </Card>

        <Card title="Recent activity">
          {activity.length === 0 ? (
            <p className="muted small">No activity recorded yet.</p>
          ) : (
            <div className="stack">
              {activity.map((item) => (
                <div key={item.id} className="row" style={{ justifyContent: "space-between", gap: "1rem" }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: "0.85rem" }}>
                      <strong>{item.actor || "system"}</strong> {item.action.replace(/_/g, " ")}
                    </div>
                    <div className="small muted">
                      {item.entityType}
                      {item.entityId ? ` · ${item.entityId.slice(0, 10)}` : ""}
                    </div>
                  </div>
                  <span className="small muted" style={{ whiteSpace: "nowrap" }}>
                    {formatDate(item.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Card title="Quick actions">
        <div className="row">
          <Button onClick={() => navigate("/admin/pages/new")} icon={<Plus size={15} />}>Page</Button>
          <Button onClick={() => navigate("/admin/components/new")} icon={<Plus size={15} />}>Component</Button>
          <Button onClick={() => navigate("/admin/blogs/new")} icon={<Plus size={15} />}>Blog post</Button>
          <Button onClick={() => navigate("/admin/gallery/new")} icon={<Plus size={15} />}>Gallery</Button>
          <Button onClick={() => navigate("/admin/media")} icon={<Plus size={15} />}>Upload media</Button>
        </div>
      </Card>
    </>
  );
}
