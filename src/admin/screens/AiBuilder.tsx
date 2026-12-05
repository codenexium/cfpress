import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  Circle,
  CircleDashed,
  History,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Square,
  TriangleAlert,
  Wand2,
  XCircle,
} from "lucide-react";
import { AI_BUILD_TEMPLATES } from "../../shared/constants";
import { api, errorMessage } from "../api";
import { useAsync } from "../hooks";
import { useRouter } from "../router";
import type {
  AiBuildDetail,
  AiBuildOptions,
  AiBuildSession,
  AiBuildStep,
  Tone,
} from "../types";
import {
  Badge,
  Button,
  Field,
  PageHeader,
  Select,
  Spinner,
  TextArea,
  Toggle,
  formatDate,
  useToast,
} from "../ui";

const DEFAULT_OPTIONS: AiBuildOptions = {
  images: true,
  blog: true,
  gallery: true,
  plugins: true,
  applyDesign: true,
  fillBusiness: true,
  publish: false,
  contentMode: "add",
  maxPages: 6,
};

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

function statusTone(status: string): Tone {
  switch (status) {
    case "complete":
    case "ready":
      return "success";
    case "building":
    case "planning":
      return "info";
    case "failed":
      return "danger";
    case "skipped":
    case "cancelled":
      return "warning";
    default:
      return "neutral";
  }
}

function stepIcon(status: string) {
  switch (status) {
    case "complete":
      return <CheckCircle2 size={17} />;
    case "failed":
      return <XCircle size={17} />;
    case "running":
      return <Loader2 size={17} className="spin" />;
    case "skipped":
      return <SkipForward size={17} />;
    case "cancelled":
      return <CircleDashed size={17} />;
    default:
      return <Circle size={17} />;
  }
}

function StepActions({
  step,
  onPreview,
}: {
  step: AiBuildStep;
  onPreview: (target: { pageId?: string | undefined; postId?: string | undefined }) => void;
}) {
  if (step.status !== "complete") return null;
  if (step.artifactType === "page" && step.output.artifactId) {
    return (
      <Button size="sm" variant="ghost" onClick={() => onPreview({ pageId: step.output.artifactId })}>
        Preview
      </Button>
    );
  }
  if (step.artifactType === "post" && step.output.artifactId) {
    return (
      <Button size="sm" variant="ghost" onClick={() => onPreview({ postId: step.output.artifactId })}>
        Preview
      </Button>
    );
  }
  return null;
}

export function AiBuilderScreen({ id }: { id?: string | undefined }) {
  const { navigate } = useRouter();
  const { notify } = useToast();
  const history = useAsync(() => api<{ items: AiBuildSession[] }>("/api/admin/ai/builds"), []);
  const generations = useAsync(() => api<{ items: GenerationRow[] }>("/api/admin/ai/generations"), []);
  const [instruction, setInstruction] = useState("");
  const [options, setOptions] = useState<AiBuildOptions>(DEFAULT_OPTIONS);
  const [session, setSession] = useState<AiBuildSession | null>(null);
  const [steps, setSteps] = useState<AiBuildStep[]>([]);
  const [messages, setMessages] = useState<AiBuildDetail["messages"]>([]);
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [acting, setActing] = useState(false);
  const [error, setError] = useState("");
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewLabel, setPreviewLabel] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [generationsOpen, setGenerationsOpen] = useState(true);
  const [chatOpen, setChatOpen] = useState(true);
  const [setupOpen, setSetupOpen] = useState(() => window.innerWidth > 900);
  const runningRef = useRef(false);
  const stopRef = useRef(false);

  const applyDetail = useCallback((detail: AiBuildDetail) => {
    setSession(detail.session);
    setSteps(detail.steps);
    setMessages(detail.messages);
    if (detail.error) setError(detail.error);
    else setError("");
  }, []);

  const loadDetail = useCallback(
    async (sessionId: string) => {
      setDetailLoading(true);
      try {
        const detail = await api<AiBuildDetail>(`/api/admin/ai/builds/${sessionId}`);
        applyDetail(detail);
      } catch (cause) {
        setError(errorMessage(cause));
      } finally {
        setDetailLoading(false);
      }
    },
    [applyDetail],
  );

  useEffect(() => {
    if (id) {
      void loadDetail(id);
    } else {
      setSession(null);
      setSteps([]);
      setMessages([]);
      setPreviewUrl("");
      setPreviewLabel("");
      setError("");
    }
  }, [id, loadDetail]);

  useEffect(() => {
    return () => {
      stopRef.current = true;
    };
  }, []);

  const updateOption = <K extends keyof AiBuildOptions>(key: K, value: AiBuildOptions[K]) => {
    setOptions((current) => ({ ...current, [key]: value }));
  };

  const createBuild = async () => {
    const text = instruction.trim();
    if (text.length < 3) {
      notify("Describe the site you want to build first.", "warning");
      return;
    }
    setLoading(true);
    setError("");
    setPreviewUrl("");
    setPreviewLabel("");
    try {
      const detail = await api<AiBuildDetail>("/api/admin/ai/builds", {
        method: "POST",
        body: { instruction: text, options },
      });
      applyDetail(detail);
      history.reload();
      navigate(`/admin/ai/${detail.session.id}`);
      notify("Plan ready. Review it, then start the build.", "success");
    } catch (cause) {
      const message = errorMessage(cause);
      setError(message);
      notify(message, "danger");
    } finally {
      setLoading(false);
    }
  };

  const showPreview = useCallback(
    async (target: { pageId?: string | undefined; postId?: string | undefined } = {}) => {
      if (!session) return;
      setPreviewLoading(true);
      try {
        const result = await api<{ url: string; title?: string; path?: string }>(
          `/api/admin/ai/builds/${session.id}/preview`,
          { method: "POST", body: target },
        );
        setPreviewUrl(result.url);
        setPreviewLabel(result.title ?? result.path ?? (target.postId ? "Article preview" : "Page preview"));
      } catch (cause) {
        notify(errorMessage(cause), "danger");
      } finally {
        setPreviewLoading(false);
      }
    },
    [session, notify],
  );

  useEffect(() => {
    if (session?.status === "complete" && !previewUrl && !previewLoading) {
      void showPreview();
    }
    // Only auto-preview once the build reaches a terminal, viewable state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.status]);

  const runSession = useCallback(
    async (sessionId: string, startStepId: string | null = null) => {
      if (runningRef.current) return;
      runningRef.current = true;
      stopRef.current = false;
      setRunning(true);
      setError("");
      let nextStepId = startStepId;
      try {
        while (!stopRef.current) {
          const detail = await api<AiBuildDetail>(`/api/admin/ai/builds/${sessionId}/run`, {
            method: "POST",
            body: nextStepId ? { stepId: nextStepId } : {},
          });
          applyDetail(detail);
          history.reload();
          if (detail.error) {
            notify(detail.error, "danger");
            break;
          }
          if (detail.done) {
            notify("Build complete. Review the pages, then publish when ready.", "success");
            break;
          }
          nextStepId = detail.nextStepId ?? null;
          if (!nextStepId) break;
        }
        if (stopRef.current) notify("Build paused. You can continue at any time.", "info");
      } catch (cause) {
        const message = errorMessage(cause);
        setError(message);
        notify(message, "danger");
      } finally {
        runningRef.current = false;
        setRunning(false);
      }
    },
    [applyDetail, history, notify],
  );

  const skipStep = async (stepId: string) => {
    if (!session || acting) return;
    setActing(true);
    try {
      const detail = await api<AiBuildDetail>(`/api/admin/ai/builds/${session.id}/skip`, {
        method: "POST",
        body: { stepId },
      });
      applyDetail(detail);
      history.reload();
      notify("Step skipped.", "info");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setActing(false);
    }
  };

  const cancelBuild = async () => {
    if (!session || acting) return;
    if (!window.confirm("Stop this build? Pending steps will be cancelled.")) return;
    setActing(true);
    try {
      const detail = await api<AiBuildDetail>(`/api/admin/ai/builds/${session.id}/cancel`, {
        method: "POST",
      });
      applyDetail(detail);
      history.reload();
      notify("Build cancelled.", "info");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setActing(false);
    }
  };

  const publishBuild = async () => {
    if (!session || acting) return;
    setActing(true);
    try {
      const detail = await api<AiBuildDetail & { published: number }>(
        `/api/admin/ai/builds/${session.id}/publish`,
        { method: "POST" },
      );
      applyDetail(detail);
      history.reload();
      notify(`Published ${detail.published} item${detail.published === 1 ? "" : "s"}.`, "success");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setActing(false);
    }
  };

  const rollbackBuild = async () => {
    if (!session || acting) return;
    if (!window.confirm("Remove every page, post, gallery, component, and image created by this build? This cannot be undone.")) {
      return;
    }
    setActing(true);
    try {
      const detail = await api<AiBuildDetail & { removed: Record<string, number>; notes: string[] }>(
        `/api/admin/ai/builds/${session.id}/rollback`,
        { method: "POST" },
      );
      applyDetail(detail);
      history.reload();
      setPreviewUrl("");
      const total = Object.entries(detail.removed)
        .filter(([key]) => key !== "pluginsKept")
        .reduce((sum, [, value]) => sum + value, 0);
      notify(`Rolled back ${total} artifact${total === 1 ? "" : "s"}.`, "success");
      for (const note of detail.notes) notify(note, "warning");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setActing(false);
    }
  };

  const builtPages = steps.filter(
    (step) => step.status === "complete" && step.artifactType === "page" && step.output.artifactId,
  );
  const builtPosts = steps.filter(
    (step) => step.status === "complete" && step.artifactType === "post" && step.output.artifactId,
  );
  const canRun = Boolean(
    session && !running && !["complete", "cancelled", "rolled_back"].includes(session.status),
  );
  const hasProgress = steps.some((step) => step.status === "complete" || step.status === "skipped");

  const previewPane = (
    <div className="builder-preview">
      <div className="builder-pane-head">
        <span>
          <Sparkles size={15} /> Live preview
        </span>
        <div className="builder-pane-actions">
          {!chatOpen ? (
            <button
              type="button"
              className="builder-pane-toggle"
              title="Show chat"
              onClick={() => setChatOpen(true)}
            >
              <PanelLeftOpen size={16} />
            </button>
          ) : null}
          {session ? (
            <Button
              size="sm"
              variant="ghost"
              title="Refresh preview"
              disabled={previewLoading}
              onClick={() => void showPreview()}
            >
              <RefreshCw size={14} />
            </Button>
          ) : null}
        </div>
      </div>

      {builtPages.length || builtPosts.length ? (
        <div className="builder-preview-pages">
          {builtPages.map((step) => (
            <button
              key={step.id}
              type="button"
              className="builder-preview-page"
              onClick={() => void showPreview({ pageId: step.output.artifactId })}
            >
              {step.output.title || step.label}
            </button>
          ))}
          {builtPosts.map((step) => (
            <button
              key={step.id}
              type="button"
              className="builder-preview-page is-post"
              onClick={() => void showPreview({ postId: step.output.artifactId })}
            >
              {step.output.title || step.label}
            </button>
          ))}
        </div>
      ) : null}

      <div className="builder-preview-frame">
        {previewLoading ? <Spinner label="Rendering preview" /> : null}
        {previewUrl ? (
          <iframe src={previewUrl} title={previewLabel || "Site preview"} loading="lazy" />
        ) : (
          !previewLoading && (
            <div className="builder-preview-empty">
              <Sparkles size={22} />
              <p>Completed pages appear here. Draft articles render inside blog tags while previewing.</p>
            </div>
          )
        )}
      </div>
      {previewLabel ? <p className="builder-preview-caption">{previewLabel}</p> : null}
    </div>
  );

  return (
    <div>
      <PageHeader
        title="AI Builder"
        subtitle="Describe a site once. CFPress plans it, builds every page, and leaves everything in draft until you publish."
      />

      {error ? <div className="callout callout-danger">{error}</div> : null}

      <div className="builder-shell">
        <div className="builder-toolbar">
          <div className="builder-toolbar-info">
            <span className="builder-toolbar-mark">
              <Wand2 size={18} />
            </span>
            <div className="builder-toolbar-text">
              <div className="builder-toolbar-title">
                <strong>{session ? session.title : "New build"}</strong>
                {session ? (
                  <Badge tone={statusTone(session.status)}>{session.status.replace("_", " ")}</Badge>
                ) : (
                  <Badge tone="info">draft</Badge>
                )}
              </div>
              <p className="builder-toolbar-sub">
                {session
                  ? session.summary
                  : "Describe the site you want, then preview it live as CFPress builds."}
              </p>
            </div>
            {session ? (
              <div className="builder-counts builder-counts-compact">
                {[
                  ["Pages", session.plan.counts.pages],
                  ["Components", session.plan.counts.components],
                  ["Images", session.plan.counts.images],
                  ["Galleries", session.plan.counts.galleries],
                  ["Articles", session.plan.counts.posts],
                  ["Plugins", session.plan.counts.plugins],
                ].map(([label, value]) => (
                  <span key={String(label)} className="builder-count">
                    <strong>{value}</strong>
                    {label}
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          <div className="builder-toolbar-actions">
            {session ? (
              <Button variant="ghost" size="sm" icon={<Plus size={15} />} onClick={() => navigate("/admin/ai")}>
                New
              </Button>
            ) : null}
            {session ? (
              running ? (
                <Button
                  variant="danger"
                  size="sm"
                  icon={<Square size={14} />}
                  onClick={() => {
                    stopRef.current = true;
                  }}
                >
                  Stop
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Play size={14} />}
                  disabled={!canRun || acting}
                  onClick={() => void runSession(session.id)}
                >
                  {hasProgress ? "Continue" : "Start build"}
                </Button>
              )
            ) : null}
            {session && session.status === "building" ? (
              <Button variant="ghost" size="sm" disabled={acting} onClick={cancelBuild}>
                Cancel
              </Button>
            ) : null}
            {session && (session.status === "complete" || builtPages.length > 0 || builtPosts.length > 0) ? (
              <Button
                variant="subtle"
                size="sm"
                icon={<CheckCircle2 size={14} />}
                disabled={acting || running}
                onClick={publishBuild}
              >
                Publish
              </Button>
            ) : null}
            {session && hasProgress && session.status !== "rolled_back" ? (
              <Button
                variant="ghost"
                size="sm"
                icon={<RotateCcw size={14} />}
                disabled={acting || running}
                onClick={rollbackBuild}
              >
                Roll back
              </Button>
            ) : null}
          </div>
        </div>

        {!session ? (
          <section className={`builder-setup ${setupOpen ? "is-open" : ""}`}>
            <div className="builder-setup-head">
              <button
                type="button"
                className="builder-setup-toggle"
                onClick={() => setSetupOpen((open) => !open)}
                aria-expanded={setupOpen}
              >
                <SlidersHorizontal size={15} /> Build setup
                <ChevronDown size={16} className="builder-setup-chevron" />
              </button>
              <span className="builder-setup-hint">
                Mention the business, audience, pages, and the feeling you want.
              </span>
            </div>

            {setupOpen ? (
              <div className="builder-setup-body">
                <div className="builder-templates">
                  {AI_BUILD_TEMPLATES.map((template) => (
                    <button
                      key={template.key}
                      type="button"
                      className="builder-template"
                      onClick={() => setInstruction(template.instruction)}
                    >
                      {template.label}
                    </button>
                  ))}
                </div>

                <div className="builder-options">
                  <Toggle
                    checked={options.fillBusiness}
                    onChange={(value) => updateOption("fillBusiness", value)}
                    label="Fill empty business details"
                    hint="Only blank fields are touched."
                  />
                  <Toggle
                    checked={options.applyDesign}
                    onChange={(value) => updateOption("applyDesign", value)}
                    label="Apply an AI theme"
                    hint="Colours, fonts, and spacing."
                  />
                  <Toggle
                    checked={options.images}
                    onChange={(value) => updateOption("images", value)}
                    label="Generate images"
                    hint="Hero and section photography."
                  />
                  <Toggle
                    checked={options.gallery}
                    onChange={(value) => updateOption("gallery", value)}
                    label="Build galleries"
                    hint="Reusable galleries from generated images."
                  />
                  <Toggle
                    checked={options.blog}
                    onChange={(value) => updateOption("blog", value)}
                    label="Draft articles"
                    hint="A blog list plus starter posts."
                  />
                  <Toggle
                    checked={options.plugins}
                    onChange={(value) => updateOption("plugins", value)}
                    label="Create plugins when asked"
                    hint="Forms and interactive features."
                  />
                  <Toggle
                    checked={options.publish}
                    onChange={(value) => updateOption("publish", value)}
                    label="Publish when finished"
                    hint="Off keeps every artifact in draft."
                  />
                </div>

                <div className="builder-setup-footer">
                  <Field label="Page budget">
                    <Select
                      value={options.maxPages}
                      onChange={(event) => updateOption("maxPages", Number(event.target.value))}
                    >
                      {[3, 4, 5, 6, 8, 10, 12].map((count) => (
                        <option key={count} value={count}>
                          Up to {count} pages
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <p className="builder-muted">
                    Never overwrites existing pages. Conflicting slugs and paths are auto-suffixed and
                    reported in the plan.
                  </p>
                </div>
              </div>
            ) : null}
          </section>
        ) : null}

        <div className={`builder-workspace ${chatOpen ? "" : "is-chat-collapsed"}`}>
          <div className="builder-chat-pane">
            <div className="builder-pane-head builder-pane-head-chat">
              <button
                type="button"
                className="builder-pane-toggle"
                title="Collapse chat"
                onClick={() => setChatOpen(false)}
              >
                <PanelLeftClose size={16} />
              </button>
            </div>

            <div className="builder-pane-scroll">
              {!session ? (
                <div className="builder-start">
                  <div className="builder-hero">
                    <span className="builder-hero-icon">
                      <Wand2 size={24} />
                    </span>
                    <div>
                      <h2>What should we build?</h2>
                      <p>
                        One prompt becomes a complete Cloudflare-native site: pages, shared components, images,
                        galleries, articles, plugins, and a matching theme.
                      </p>
                    </div>
                  </div>

                  <Field label="Describe your website">
                    <TextArea
                      className="builder-prompt"
                      rows={5}
                      value={instruction}
                      placeholder="Build a warm, modern website for a family-run bakery in Lisbon. Include a home page with a large hero and featured pastries, a menu, a gallery, an about page, and a contact page with opening hours."
                      onChange={(event) => setInstruction(event.target.value)}
                    />
                  </Field>

                  <div className="builder-start-actions">
                    <Button
                      variant="primary"
                      size="md"
                      icon={loading ? <Loader2 size={16} className="spin" /> : <Sparkles size={16} />}
                      disabled={loading || instruction.trim().length < 3}
                      onClick={createBuild}
                    >
                      {loading ? "Planning your site…" : "Create build plan"}
                    </Button>
                  </div>
                </div>
              ) : detailLoading ? (
                <Spinner label="Loading build" />
              ) : (
                <div className="builder-detail">
                  {session.plan.notes.length ? (
                    <div className="builder-notes">
                      <strong>Safety adjustments</strong>
                      <ul>
                        {session.plan.notes.map((note) => (
                          <li key={note}>{note}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  <div className="builder-chat">
                    {messages.slice(-12).map((message) => (
                      <div key={message.id} className={`builder-message is-${message.role}`}>
                        <span className="builder-message-role">{message.role === "user" ? "You" : "Builder"}</span>
                        <p>{message.content}</p>
                      </div>
                    ))}
                  </div>

                  <div className="builder-steps-head">Build steps</div>
                  <div className="builder-steps">
                    {steps.map((step) => (
                      <div key={step.id} className={`builder-step is-${step.status}`}>
                        <span className={`builder-step-icon is-${step.status}`}>{stepIcon(step.status)}</span>
                        <div className="builder-step-body">
                          <div className="builder-step-title">
                            <strong>{step.label}</strong>
                            <span className="builder-step-kind">{step.kind}</span>
                          </div>
                          {step.status === "failed" && step.error ? (
                            <p className="builder-step-error">
                              <TriangleAlert size={14} /> {step.error}
                            </p>
                          ) : step.output.message ? (
                            <p className="builder-step-message">{step.output.message}</p>
                          ) : null}
                          {step.output.notes?.length ? (
                            <ul className="builder-step-notes">
                              {step.output.notes.map((note) => (
                                <li key={note}>{note}</li>
                              ))}
                            </ul>
                          ) : null}
                          <div className="builder-step-actions">
                            <StepActions step={step} onPreview={showPreview} />
                            {step.status === "failed" && !running ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<RefreshCw size={13} />}
                                disabled={acting}
                                onClick={() => void runSession(session.id, step.id)}
                              >
                                Retry
                              </Button>
                            ) : null}
                            {(step.status === "pending" || step.status === "failed") && !running ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<SkipForward size={13} />}
                                disabled={acting}
                                onClick={() => void skipStep(step.id)}
                              >
                                Skip
                              </Button>
                            ) : null}
                            {step.tokensOut ? (
                              <span className="builder-step-tokens">{step.tokensIn + step.tokensOut} tokens</span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {previewPane}
        </div>
      </div>

      <section className={`builder-history ${historyOpen ? "is-open" : ""}`}>
        <div className="builder-history-head">
          <button
            type="button"
            className="builder-history-toggle"
            onClick={() => setHistoryOpen((open) => !open)}
            aria-expanded={historyOpen}
          >
            <History size={15} /> Builds
            <ChevronDown size={16} className="builder-history-chevron" />
          </button>
          <Button size="sm" variant="ghost" onClick={history.reload} title="Refresh builds">
            <RefreshCw size={14} />
          </Button>
        </div>

        {historyOpen ? (
          <div className="builder-history-body">
            {history.loading ? <Spinner label="Loading builds" /> : null}
            {history.error ? <p className="builder-muted">{history.error}</p> : null}
            <div className="builder-history-list">
              {(history.data?.items ?? []).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`builder-history-item ${session?.id === item.id ? "is-active" : ""}`}
                  onClick={() => navigate(`/admin/ai/${item.id}`)}
                >
                  <span className="builder-history-title">{item.title || "Untitled build"}</span>
                  <span className="builder-history-meta">
                    <Badge tone={statusTone(item.status)}>{item.status.replace("_", " ")}</Badge>
                    <span>{formatDate(item.createdAt)}</span>
                  </span>
                  <span className="builder-history-progress">
                    {item.plan.counts.pages} pages · {item.plan.counts.posts} articles
                  </span>
                </button>
              ))}
              {!history.loading && !history.error && !(history.data?.items ?? []).length ? (
                <p className="builder-muted">No builds yet. Describe your first site above to get started.</p>
              ) : null}
            </div>
          </div>
        ) : null}
      </section>

      <section className={`builder-history ${generationsOpen ? "is-open" : ""}`}>
        <div className="builder-history-head">
          <button
            type="button"
            className="builder-history-toggle"
            onClick={() => setGenerationsOpen((open) => !open)}
            aria-expanded={generationsOpen}
          >
            <Sparkles size={15} /> Recent generations
            <ChevronDown size={16} className="builder-history-chevron" />
          </button>
          <Button size="sm" variant="ghost" onClick={generations.reload} title="Refresh generations">
            <RefreshCw size={14} />
          </Button>
        </div>

        {generationsOpen ? (
          <div className="builder-history-body">
            {generations.loading ? <Spinner label="Loading generations" /> : null}
            {generations.error ? <p className="builder-muted">{generations.error}</p> : null}
            {generations.data && generations.data.items.length === 0 ? (
              <p className="builder-muted">No generations yet.</p>
            ) : null}
            {generations.data && generations.data.items.length > 0 ? (
              <div className="table-wrap">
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
                    {generations.data.items.map((item) => (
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
                          {item.error ? (
                            <div className="small" style={{ color: "var(--danger)" }}>
                              {item.error}
                            </div>
                          ) : null}
                        </td>
                        <td className="small muted">
                          {item.tokensIn}/{item.tokensOut}
                        </td>
                        <td className="small muted">{formatDate(item.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
