import { useEffect, useState } from "react";
import { Plus, Save, Trash2 } from "lucide-react";
import { api, errorMessage } from "../api";
import type { AppearanceData } from "../types";
import { useAsync } from "../hooks";
import {
  Button,
  Card,
  ErrorState,
  Field,
  IconButton,
  PageHeader,
  Select,
  Spinner,
  TextArea,
  TextInput,
  useToast,
} from "../ui";

interface AppearanceDraft {
  containerWidth: string;
  globalCss: string;
  fonts: string;
  defaultHeaderComponent: string;
  defaultFooterComponent: string;
}

export function AppearanceScreen() {
  const { notify } = useToast();
  const data = useAsync(() => api<AppearanceData>("/api/admin/appearance"));
  const [draft, setDraft] = useState<AppearanceDraft>({
    containerWidth: "1200px",
    globalCss: "",
    fonts: "",
    defaultHeaderComponent: "",
    defaultFooterComponent: "",
  });
  const [tokens, setTokens] = useState<Array<{ tokenKey: string; value: string }>>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!data.data) return;
    setDraft({
      containerWidth: data.data.appearance.containerWidth,
      globalCss: data.data.appearance.globalCss,
      fonts: data.data.appearance.fonts.join(", "),
      defaultHeaderComponent: data.data.appearance.defaultHeaderComponent,
      defaultFooterComponent: data.data.appearance.defaultFooterComponent,
    });
    setTokens(Object.entries(data.data.tokens).map(([tokenKey, value]) => ({ tokenKey, value })));
  }, [data.data]);

  function tokenCategory(key: string): "color" | "font" | "layout" | "custom" {
    if (key.includes("font")) return "font";
    if (key === "radius" || key === "container") return "layout";
    if (/^#|color|slate|muted|surface|background|border|success|danger|primary/.test(key)) return "color";
    return "custom";
  }

  async function save() {
    setSaving(true);
    try {
      await api("/api/admin/appearance", {
        method: "PUT",
        body: {
          containerWidth: draft.containerWidth,
          globalCss: draft.globalCss,
          fonts: draft.fonts
            .split(",")
            .map((font) => font.trim())
            .filter(Boolean),
          defaultHeaderComponent: draft.defaultHeaderComponent,
          defaultFooterComponent: draft.defaultFooterComponent,
        },
      });
      const cleaned = tokens.filter((token) => token.tokenKey.trim() && token.value.trim());
      if (cleaned.length) {
        await api("/api/admin/design-tokens", {
          method: "PUT",
          body: {
            tokens: cleaned.map((token) => ({
              tokenKey: token.tokenKey.trim(),
              value: token.value,
              category: tokenCategory(token.tokenKey),
            })),
          },
        });
      }
      notify("Appearance saved", "success");
      data.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setSaving(false);
    }
  }

  async function deleteToken(key: string) {
    try {
      await api(`/api/admin/design-tokens/${encodeURIComponent(key)}`, { method: "DELETE" });
      setTokens((current) => current.filter((token) => token.tokenKey !== key));
      notify("Token deleted", "success");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  function updateToken(index: number, patch: Partial<{ tokenKey: string; value: string }>) {
    setTokens((current) => current.map((token, position) => (position === index ? { ...token, ...patch } : token)));
  }

  if (data.loading && !data.data) return <Spinner label="Loading appearance" />;
  if (data.error) return <ErrorState message={data.error} onRetry={data.reload} />;

  return (
    <>
      <PageHeader
        title="Appearance"
        subtitle="Design tokens, global CSS, fonts, and optional default header/footer slots."
        actions={
          <Button variant="primary" icon={<Save size={15} />} onClick={() => void save()} disabled={saving}>
            {saving ? "Saving…" : "Save appearance"}
          </Button>
        }
      />

      <div className="two-col">
        <Card title="Layout & slots">
          <Field label="Container width">
            <TextInput
              value={draft.containerWidth}
              onChange={(event) => setDraft({ ...draft, containerWidth: event.target.value })}
              placeholder="1200px"
            />
          </Field>
          <Field label="Fonts" hint="Comma-separated font families loaded for the public site.">
            <TextInput
              value={draft.fonts}
              onChange={(event) => setDraft({ ...draft, fonts: event.target.value })}
              placeholder="Inter, Inter Tight"
            />
          </Field>
          <Field label="Default header component" hint="Added to pages that include a header, unless overridden.">
            <Select
              value={draft.defaultHeaderComponent}
              onChange={(event) => setDraft({ ...draft, defaultHeaderComponent: event.target.value })}
            >
              <option value="">None</option>
              {data.data?.components.map((component) => (
                <option key={component.id} value={component.slug}>
                  {component.name} ({component.type})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Default footer component">
            <Select
              value={draft.defaultFooterComponent}
              onChange={(event) => setDraft({ ...draft, defaultFooterComponent: event.target.value })}
            >
              <option value="">None</option>
              {data.data?.components.map((component) => (
                <option key={component.id} value={component.slug}>
                  {component.name} ({component.type})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Global CSS" hint="Injected on every public page, after base styles.">
            <TextArea
              className="code"
              value={draft.globalCss}
              onChange={(event) => setDraft({ ...draft, globalCss: event.target.value })}
              rows={10}
              spellCheck={false}
            />
          </Field>
        </Card>

        <Card
          title="Design tokens"
          description="CSS variables exposed to UnoCSS utilities and your CSS."
          actions={
            <Button size="sm" icon={<Plus size={14} />} onClick={() => setTokens((current) => [...current, { tokenKey: "", value: "" }])}>
              Add token
            </Button>
          }
        >
          <div className="stack">
            {tokens.map((token, index) => (
              <div key={`${token.tokenKey}-${index}`} className="row" style={{ gap: "0.4rem", alignItems: "flex-end" }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Field label={index === 0 ? "Token" : ""}>
                    <TextInput
                      value={token.tokenKey}
                      onChange={(event) => updateToken(index, { tokenKey: event.target.value })}
                      placeholder="primary"
                    />
                  </Field>
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Field label={index === 0 ? "Value" : ""}>
                    <TextInput
                      value={token.value}
                      onChange={(event) => updateToken(index, { value: event.target.value })}
                      placeholder="#4F46E5"
                    />
                  </Field>
                </div>
                <div className="row" style={{ gap: "0.1rem", paddingBottom: "1rem" }}>
                  {token.value.startsWith("#") ? (
                    <input
                      type="color"
                      value={/^#[0-9a-f]{6}$/i.test(token.value) ? token.value : "#4F46E5"}
                      onChange={(event) => updateToken(index, { value: event.target.value })}
                      style={{ width: 34, height: 34, border: "1px solid var(--border)", borderRadius: 6, padding: 2 }}
                      aria-label="Pick color"
                    />
                  ) : null}
                  <IconButton label="Delete token" className="is-danger" onClick={() => void deleteToken(token.tokenKey)} disabled={!token.tokenKey}>
                    <Trash2 size={15} />
                  </IconButton>
                </div>
              </div>
            ))}
          </div>
          <p className="small muted" style={{ marginTop: "0.75rem" }}>
            Token names are lowercase letters, numbers, and hyphens. They become <span className="inline-code">--cf-&lt;token&gt;</span>.
          </p>
        </Card>
      </div>
    </>
  );
}
