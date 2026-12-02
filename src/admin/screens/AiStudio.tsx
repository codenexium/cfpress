import { useState, type FormEvent } from "react";
import { RefreshCw, Sparkles } from "lucide-react";
import { api, errorMessage } from "../api";
import type { AiGenerationResult } from "../types";
import { useAsync } from "../hooks";
import { useRouter } from "../router";
import {
  Badge,
  Button,
  Card,
  Field,
  PageHeader,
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

type Kind = "page" | "component" | "content" | "plugin" | "alt-text";

interface GenerationRow {
  id: string;
  provider: string;
  model: string;
  kind: string;
  prompt: string;
  status: string;
  error: string;
  tokensIn: number;
  tokensOut: number;
  createdAt: string;
}

export function AiStudioScreen() {
  const { navigate } = useRouter();
  const { notify } = useToast();
  const history = useAsync(() => api<{ items: GenerationRow[] }>("/api/admin/ai/generations"), []);
  const [kind, setKind] = useState<Kind>("page");
  const [prompt, setPrompt] = useState("");
  const [create, setCreate] = useState(false);
  const [install, setInstall] = useState(false);
  const [mediaId, setMediaId] = useState("");
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AiGenerationResult | null>(null);

  async function generate(event: FormEvent) {
    event.preventDefault();
    if (prompt.trim().length < 3) return;
    setBusy(true);
    try {
      const context: Record<string, unknown> = {};
      if (create) context.create = true;
      if (install) context.install = true;
      if (kind === "alt-text" && mediaId) context.mediaId = mediaId;
      const response = await api<AiGenerationResult>("/api/admin/ai/generate", {
        method: "POST",
        body: {
          kind,
          prompt,
          context,
          ...(provider ? { provider } : {}),
          ...(model ? { model } : {}),
        },
      });
      setResult(response);
      notify("Generation complete", "success");
      history.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(false);
    }
  }

  const created = result?.created as { type?: string; id?: string } | null;

  return (
    <>
      <PageHeader
        title="AI Studio"
        subtitle="Generate pages, components, posts, plugins, and alt text from business-aware context."
      />

      <div className="two-col">
        <Card title="Generate">
          <Tabs
            value={kind}
            onChange={(value) => {
              setKind(value);
              setResult(null);
            }}
            tabs={[
              { value: "page", label: "Page" },
              { value: "component", label: "Component" },
              { value: "content", label: "Post" },
              { value: "plugin", label: "Plugin" },
              { value: "alt-text", label: "Alt text" },
            ]}
          />
          <form onSubmit={generate}>
            <Field label="Prompt" required hint="Be specific about sections, tone, and calls to action.">
              <TextArea
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                rows={6}
                placeholder="A landing page for a boutique architecture studio with projects, services, and contact."
              />
            </Field>

            {kind === "alt-text" ? (
              <Field label="Media ID" hint="Applies alt text to an existing media item.">
                <TextInput value={mediaId} onChange={(event) => setMediaId(event.target.value)} />
              </Field>
            ) : null}

            <div className="form-grid">
              <Field label="Provider override">
                <Select value={provider} onChange={(event) => setProvider(event.target.value)}>
                  <option value="">Default</option>
                  <option value="workers-ai">Workers AI</option>
                  <option value="openai">OpenAI</option>
                  <option value="anthropic">Anthropic</option>
                </Select>
              </Field>
              <Field label="Model override">
                <TextInput value={model} onChange={(event) => setModel(event.target.value)} placeholder="Default" />
              </Field>
            </div>

            {kind === "page" || kind === "component" || kind === "content" ? (
              <Toggle checked={create} onChange={setCreate} label="Save as a draft" hint="Creates the item immediately." />
            ) : null}
            {kind === "plugin" ? (
              <Toggle checked={install} onChange={setInstall} label="Install generated plugin" hint="Validates and creates its tables." />
            ) : null}

            <div className="form-actions">
              <Button type="submit" variant="primary" icon={<Sparkles size={15} />} disabled={busy || prompt.trim().length < 3}>
                {busy ? "Generating…" : "Generate"}
              </Button>
            </div>
          </form>
        </Card>

        <Card title="Result" actions={result ? <Badge tone="info">{result.kind}</Badge> : undefined}>
          {!result ? (
            <p className="muted small">Generated output appears here. Nothing is published automatically.</p>
          ) : (
            <>
              <div className="row" style={{ gap: "0.5rem", marginBottom: "0.6rem" }}>
                <Badge tone="success">{result.provider}</Badge>
                <span className="small muted">{result.model}</span>
                <span className="small muted">
                  {result.tokensIn} in · {result.tokensOut} out
                </span>
              </div>
              {created?.id ? (
                <Button
                  size="sm"
                  variant="subtle"
                  style={{ marginBottom: "0.6rem" }}
                  onClick={() => {
                    if (created.type === "page") navigate(`/admin/pages/${created.id}`);
                    else if (created.type === "component") navigate(`/admin/components/${created.id}`);
                    else if (created.type === "blog") navigate(`/admin/blogs/${created.id}`);
                    else if (created.type === "plugin") navigate("/admin/plugins");
                    else navigate("/admin/media");
                  }}
                >
                  Open created {created.type}
                </Button>
              ) : null}
              <pre className="plugin-manifest-pre">{JSON.stringify(result.result, null, 2)}</pre>
            </>
          )}
        </Card>
      </div>

      <Card
        title="Recent generations"
        actions={
          <Button size="sm" icon={<RefreshCw size={14} />} onClick={history.reload}>
            Refresh
          </Button>
        }
      >
        {history.loading ? <Spinner label="Loading history" /> : null}
        {history.data && history.data.items.length === 0 ? <p className="muted small">No generations yet.</p> : null}
        <div className="table-wrap">
          {history.data && history.data.items.length > 0 ? (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Kind</th>
                  <th>Prompt</th>
                  <th>Provider</th>
                  <th>Status</th>
                  <th>Tokens</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {history.data.items.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <Badge tone="info">{item.kind}</Badge>
                    </td>
                    <td className="small muted" style={{ maxWidth: 320 }}>
                      {item.prompt.slice(0, 90)}
                      {item.prompt.length > 90 ? "…" : ""}
                    </td>
                    <td className="small muted">
                      {item.provider}
                      <div className="small muted">{item.model}</div>
                    </td>
                    <td>
                      <Badge tone={statusTone(item.status)}>{item.status}</Badge>
                      {item.error ? <div className="small" style={{ color: "var(--danger)" }}>{item.error}</div> : null}
                    </td>
                    <td className="small muted">
                      {item.tokensIn}/{item.tokensOut}
                    </td>
                    <td className="small muted">{formatDate(item.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
      </Card>
    </>
  );
}
