import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  CloudUpload,
  Download,
  KeyRound,
  Mail,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { api, apiSensitive, downloadUrl, errorMessage } from "../api";
import { AI_PROVIDERS, AI_PROVIDER_PRESETS, EMAIL_PROVIDERS, type AiProvider, type EmailProvider } from "../../shared/constants";
import type {
  AccountView,
  AiModelView,
  ApiKeyView,
  BackupItem,
  ImageProvidersView,
  PasskeyView,
  ReleaseManifestView,
  SettingsData,
  UpdateCheckView,
  UpdateConfigView,
  UpdateStatusView,
} from "../types";
import { useAsync } from "../hooks";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  ErrorState,
  Field,
  IconButton,
  Modal,
  PageHeader,
  Select,
  Spinner,
  Tabs,
  TextArea,
  TextInput,
  Toggle,
  formatBytes,
  formatDate,
  statusTone,
  useToast,
} from "../ui";

type SettingsTab = "site" | "business" | "security" | "email" | "ai" | "backup" | "updates" | "keys";

const TABS: Array<{ value: SettingsTab; label: string }> = [
  { value: "site", label: "Site" },
  { value: "business", label: "Business profile" },
  { value: "security", label: "Account & Security" },
  { value: "email", label: "Email" },
  { value: "ai", label: "AI" },
  { value: "backup", label: "Backup & restore" },
  { value: "updates", label: "Updates" },
  { value: "keys", label: "API keys" },
];

export function SettingsScreen({ tab, onSessionChange }: { tab?: string; onSessionChange?: () => void }) {
  const [active, setActive] = useState<SettingsTab>(
    (TABS.find((entry) => entry.value === tab)?.value ?? "site") as SettingsTab,
  );
  const settings = useAsync(() => api<SettingsData>("/api/admin/settings"), []);

  return (
    <>
      <PageHeader title="Settings" subtitle="Site, business context, account and security, email, AI, backups, updates, and API keys." />
      <Tabs value={active} onChange={setActive} tabs={TABS} />

      {settings.loading && !settings.data ? <Spinner label="Loading settings" /> : null}
      {settings.error ? <ErrorState message={settings.error} onRetry={settings.reload} /> : null}

      {settings.data ? (
        <>
          {active === "site" ? <SiteSettings data={settings.data} onSaved={settings.reload} /> : null}
          {active === "business" ? <BusinessSettings data={settings.data} onSaved={settings.reload} /> : null}
          {active === "security" ? (
            <SecuritySettings
              data={settings.data}
              onSaved={settings.reload}
              onSessionChange={onSessionChange}
            />
          ) : null}
          {active === "email" ? <EmailSettings data={settings.data} onSaved={settings.reload} /> : null}
          {active === "ai" ? <AiSettings data={settings.data} onSaved={settings.reload} /> : null}
          {active === "backup" ? <BackupSettings /> : null}
          {active === "updates" ? <UpdateSettings /> : null}
          {active === "keys" ? <ApiKeySettings /> : null}
        </>
      ) : null}
    </>
  );
}

/* ---------------------------------- site ---------------------------------- */

function SiteSettings({ data, onSaved }: { data: SettingsData; onSaved: () => void }) {
  const { notify } = useToast();
  const [form, setForm] = useState(data.site);
  const [saving, setSaving] = useState(false);

  useEffect(() => setForm(data.site), [data.site]);

  async function save() {
    setSaving(true);
    try {
      await api("/api/admin/settings/site", {
        method: "PUT",
        body: {
          siteName: form.name,
          siteTagline: form.tagline,
          siteDescription: form.description,
          siteUrl: form.url,
        },
      });
      notify("Site settings saved", "success");
      onSaved();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card title="Site identity">
      <Field label="Site name" required>
        <TextInput value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
      </Field>
      <Field label="Tagline">
        <TextInput value={form.tagline} onChange={(event) => setForm({ ...form, tagline: event.target.value })} />
      </Field>
      <Field label="Description">
        <TextArea
          value={form.description}
          onChange={(event) => setForm({ ...form, description: event.target.value })}
          rows={2}
        />
      </Field>
      <Field label="Public URL">
        <TextInput
          type="url"
          value={form.url}
          onChange={(event) => setForm({ ...form, url: event.target.value })}
          placeholder="https://example.com"
        />
      </Field>
      <div className="form-actions">
        <Button variant="primary" onClick={() => void save()} disabled={saving}>
          {saving ? "Saving…" : "Save site"}
        </Button>
      </div>
    </Card>
  );
}

/* -------------------------------- business -------------------------------- */

function BusinessSettings({ data, onSaved }: { data: SettingsData; onSaved: () => void }) {
  const { notify } = useToast();
  const [form, setForm] = useState(data.business);
  const [saving, setSaving] = useState(false);

  useEffect(() => setForm(data.business), [data.business]);

  function update<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function save() {
    setSaving(true);
    try {
      await api("/api/admin/settings/business", { method: "PUT", body: form });
      notify("Business profile saved", "success");
      onSaved();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card title="Business profile" description="Used by AI to write accurate, on-brand content.">
      <div className="form-grid">
        <Field label="Business type">
          <TextInput value={form.businessType} onChange={(event) => update("businessType", event.target.value)} />
        </Field>
        <Field label="Business name">
          <TextInput value={form.businessName} onChange={(event) => update("businessName", event.target.value)} />
        </Field>
        <Field label="Owner name">
          <TextInput value={form.ownerName} onChange={(event) => update("ownerName", event.target.value)} />
        </Field>
        <Field label="Year established">
          <TextInput value={form.yearEstablished} onChange={(event) => update("yearEstablished", event.target.value)} />
        </Field>
      </div>
      <Field label="Tagline">
        <TextInput value={form.tagline} onChange={(event) => update("tagline", event.target.value)} />
      </Field>
      <Field label="Brand voice">
        <TextArea value={form.brandVoice} onChange={(event) => update("brandVoice", event.target.value)} rows={3} />
      </Field>
      <div className="form-grid">
        <Field label="Email">
          <TextInput type="email" value={form.email} onChange={(event) => update("email", event.target.value)} />
        </Field>
        <Field label="Phone">
          <TextInput value={form.phone} onChange={(event) => update("phone", event.target.value)} />
        </Field>
        <Field label="WhatsApp">
          <TextInput value={form.whatsapp} onChange={(event) => update("whatsapp", event.target.value)} />
        </Field>
        <Field label="Working hours">
          <TextInput value={form.workingHours} onChange={(event) => update("workingHours", event.target.value)} />
        </Field>
      </div>
      <Field label="Address">
        <TextInput value={form.address} onChange={(event) => update("address", event.target.value)} />
      </Field>
      <div className="form-grid">
        <Field label="City">
          <TextInput value={form.city} onChange={(event) => update("city", event.target.value)} />
        </Field>
        <Field label="State / region">
          <TextInput value={form.state} onChange={(event) => update("state", event.target.value)} />
        </Field>
        <Field label="Country">
          <TextInput value={form.country} onChange={(event) => update("country", event.target.value)} />
        </Field>
      </div>
      <Field label="Map embed URL">
        <TextInput value={form.mapEmbed} onChange={(event) => update("mapEmbed", event.target.value)} />
      </Field>
      <div className="form-actions">
        <Button variant="primary" onClick={() => void save()} disabled={saving}>
          {saving ? "Saving…" : "Save profile"}
        </Button>
      </div>
    </Card>
  );
}

/* -------------------------------- security -------------------------------- */

function SecuritySettings({
  data,
  onSaved,
  onSessionChange,
}: {
  data: SettingsData;
  onSaved: () => void;
  onSessionChange?: (() => void) | undefined;
}) {
  const { notify } = useToast();
  const [form, setForm] = useState(data.security);
  const [saving, setSaving] = useState(false);
  const [sessions, setSessions] = useState<Array<{ id: string; createdAt: number; expiresAt: number; userAgent: string; ip: string; current: boolean }>>([]);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [passkeyName, setPasskeyName] = useState("Primary passkey");
  const [passkeyToRevoke, setPasskeyToRevoke] = useState<PasskeyView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [emailRequest, setEmailRequest] = useState<EmailRequestState | null>(null);

  useEffect(() => setForm(data.security), [data.security]);

  async function loadSessions() {
    try {
      const result = await api<{ current: string; sessions: typeof sessions }>("/api/auth/sessions");
      setSessions(result.sessions);
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  useEffect(() => {
    void loadSessions();
  }, []);

  async function save() {
    setSaving(true);
    try {
      await apiSensitive("/api/admin/settings/security", { method: "PUT", body: form });
      notify("Security settings saved", "success");
      onSaved();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setSaving(false);
    }
  }

  async function revoke(id: string) {
    try {
      await api(`/api/auth/sessions/${id}`, { method: "DELETE" });
      notify("Session revoked", "success");
      void loadSessions();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  async function generateRecovery() {
    setBusy("recovery");
    try {
      const result = await apiSensitive<{ codes: string[]; warning: string }>("/api/admin/recovery-codes", {
        method: "POST",
        body: { confirm: true },
      });
      setCodes(result.codes);
      notify(result.warning, "warning");
      onSaved();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function revokePasskey() {
    if (!passkeyToRevoke || busy === "passkey-revoke") return;
    setBusy("passkey-revoke");
    try {
      const result = await api<{ revoked: boolean; remaining: number }>(
        `/api/auth/passkey/${passkeyToRevoke.id}`,
        { method: "DELETE" },
      );
      setPasskeyToRevoke(null);
      notify(
        result.remaining === 0
          ? "Passkey revoked. Passkey sign-in is disabled until you register a new one."
          : "Passkey revoked",
        result.remaining === 0 ? "warning" : "success",
      );
      onSaved();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function addPasskey() {
    setBusy("passkey");
    try {
      const { startRegistration } = await import("@simplewebauthn/browser");
      const options = await api<{ challengeId: string; options: Parameters<typeof startRegistration>[0]["optionsJSON"] }>(
        "/api/auth/passkey/register/options",
        { method: "POST" },
      );
      const response = await startRegistration({ optionsJSON: options.options });
      await api("/api/auth/passkey/register/verify", {
        method: "POST",
        body: { challengeId: options.challengeId, response, name: passkeyName.trim() || "Passkey" },
      });
      notify("Passkey registered", "success");
      onSaved();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      {data.account ? (
        <AccountCard account={data.account} onStart={(type, action) => setEmailRequest({ type, action })} />
      ) : null}

      <Card title="Sessions & host">
        <div className="form-grid">
          <Field label="Session lifetime (days)">
            <TextInput
              type="number"
              min={1}
              max={365}
              value={form.sessionDays}
              onChange={(event) => setForm({ ...form, sessionDays: Number(event.target.value) })}
            />
          </Field>
          <Field label="Canonical host" hint="Redirects other hosts to this one when set.">
            <TextInput
              value={form.canonicalHost}
              onChange={(event) => setForm({ ...form, canonicalHost: event.target.value })}
              placeholder="example.com"
            />
          </Field>
        </div>
        <div className="form-actions">
          <Button variant="primary" onClick={() => void save()} disabled={saving}>
            {saving ? "Saving…" : "Save security"}
          </Button>
        </div>
      </Card>

      <Card title="Recovery codes" description={`${data.recoveryRemaining} unused recovery codes remaining.`}>
        <div className="stack">
          <p className="small muted" style={{ margin: 0 }}>
            {data.recoveryMeta.generatedAt
              ? `Last generated ${formatDate(data.recoveryMeta.generatedAt)}${data.recoveryMeta.ip ? ` from ${data.recoveryMeta.ip}` : ""}.`
              : "No recovery-code set has been generated yet."}
          </p>
          <p className="small muted" style={{ margin: 0 }}>
            Only the latest set is valid. Regenerating replaces every previous code immediately.
          </p>
          <Button variant="subtle" icon={<ShieldCheck size={15} />} onClick={() => void generateRecovery()} disabled={busy === "recovery"}>
            {busy === "recovery" ? "Generating…" : "Regenerate recovery codes"}
          </Button>
          {codes ? (
            <div className="callout callout-warning">
              <p style={{ marginBottom: "0.5rem" }}>Store these somewhere safe. They will not be shown again.</p>
              <pre className="plugin-manifest-pre" style={{ maxHeight: 220 }}>{codes.join("\n")}</pre>
            </div>
          ) : null}
        </div>
      </Card>

      <Card title="Registered passkeys">
        <div className="stack">
          {data.passkeys.length === 0 ? <p className="small muted" style={{ margin: 0 }}>No passkeys registered yet.</p> : null}
          {data.passkeys.map((passkey) => (
            <div key={passkey.id} className="row" style={{ justifyContent: "space-between" }}>
              <div>
                <div className="small"><Badge tone="neutral">{passkey.name}</Badge></div>
                <div className="small muted">Registered {formatDate(passkey.createdAt)}{passkey.ip ? ` from ${passkey.ip}` : ""}</div>
                {passkey.lastUsedAt ? <div className="small muted">Last used {formatDate(passkey.lastUsedAt)}</div> : null}
              </div>
              <IconButton
                label={`Revoke ${passkey.name}`}
                className="is-danger"
                onClick={() => setPasskeyToRevoke(passkey)}
                disabled={busy === "passkey-revoke"}
              >
                <Trash2 size={15} />
              </IconButton>
            </div>
          ))}
          <div className="row" style={{ alignItems: "flex-end" }}>
            <div style={{ flex: 1 }}>
              <Field label="Passkey name">
                <TextInput value={passkeyName} onChange={(event) => setPasskeyName(event.target.value)} placeholder="Primary passkey" />
              </Field>
            </div>
            <Button icon={<KeyRound size={15} />} onClick={() => void addPasskey()} disabled={busy === "passkey"}>
              {busy === "passkey" ? "Waiting for authenticator…" : "Register a passkey"}
            </Button>
          </div>
        </div>
      </Card>

      <ConfirmDialog
        open={Boolean(passkeyToRevoke)}
        title="Revoke passkey?"
        message={
          passkeyToRevoke
            ? `Remove “${passkeyToRevoke.name}” from your account? This authenticator will no longer be able to sign in.${
                data.passkeys.length <= 1
                  ? " This is your only passkey, so passkey sign-in will be disabled. Email links, passcodes, and recovery codes still work if configured."
                  : ""
              }`
            : ""
        }
        confirmLabel={busy === "passkey-revoke" ? "Revoking…" : "Revoke passkey"}
        onConfirm={() => void revokePasskey()}
        onClose={() => {
          if (busy !== "passkey-revoke") setPasskeyToRevoke(null);
        }}
      />

      <Card title="Active sessions" actions={<Button size="sm" icon={<RefreshCw size={14} />} onClick={() => void loadSessions()}>Refresh</Button>}>
        <div className="stack">
          {sessions.length === 0 ? <p className="muted small">No sessions.</p> : null}
          {sessions.map((session) => (
            <div key={session.id} className="row" style={{ justifyContent: "space-between" }}>
              <div>
                <div className="small">
                  {session.current ? <Badge tone="success">current</Badge> : null} {session.ip || "unknown IP"}
                </div>
                <div className="small muted">{session.userAgent || "Unknown device"}</div>
                <div className="small muted">Created {formatDate(session.createdAt)}</div>
              </div>
              {!session.current ? (
                <IconButton label="Revoke" className="is-danger" onClick={() => void revoke(session.id)}>
                  <Trash2 size={15} />
                </IconButton>
              ) : null}
            </div>
          ))}
        </div>
      </Card>

      <AccountEmailDialog
        request={emailRequest}
        account={data.account}
        onClose={() => setEmailRequest(null)}
        onSaved={onSaved}
        onSessionChange={onSessionChange}
      />
    </>
  );
}

/* ----------------------------- account email ----------------------------- */

type EmailRequestState = {
  type: "primary" | "recovery";
  action: "change" | "verify";
};

type EmailChangeRequestResult = {
  requestId: string;
  expiresAt: number;
  sent: Array<{ side: "previous" | "new"; address: string }>;
  devCodes?: { previous?: string; new: string };
};

function AccountCard({
  account,
  onStart,
}: {
  account: AccountView;
  onStart: (type: "primary" | "recovery", action: "change" | "verify") => void;
}) {
  return (
    <Card
      title="Account"
      description="Your sign-in address and a backup address for security notices. Neither can be changed without confirming both the old and the new address."
    >
      {!account.emailReady && !account.devCodeFallback ? (
        <div className="callout callout-warning">
          Email delivery is not configured, so email changes and verification are unavailable. Configure a provider in{" "}
          <strong>Settings → Email</strong> first.
        </div>
      ) : null}
      {!account.emailReady && account.devCodeFallback ? (
        <div className="callout callout-info">
          Local development: email delivery is off, so verification codes will be shown in the dialog instead of being emailed.
        </div>
      ) : null}

      <div className="stack">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
          <div>
            <div className="small muted">Owner email</div>
            <div>
              <strong>{account.email}</strong>{" "}
              <Badge tone={account.emailVerifiedAt ? "success" : "warning"}>
                {account.emailVerifiedAt ? "Verified" : "Not verified"}
              </Badge>
            </div>
            {account.emailVerifiedAt ? (
              <div className="small muted">Verified {formatDate(account.emailVerifiedAt)}</div>
            ) : (
              <div className="small muted">Verify this address to confirm you can receive messages at it.</div>
            )}
          </div>
          <div className="row" style={{ gap: "0.5rem" }}>
            {!account.emailVerifiedAt ? (
              <Button size="sm" variant="subtle" onClick={() => onStart("primary", "verify")}>
                Verify
              </Button>
            ) : null}
            <Button size="sm" onClick={() => onStart("primary", "change")}>
              Change email
            </Button>
          </div>
        </div>

        <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
          <div>
            <div className="small muted">Recovery email</div>
            {account.recoveryEmail ? (
              <div>
                <strong>{account.recoveryEmail}</strong>{" "}
                <Badge tone={account.recoveryEmailVerifiedAt ? "success" : "warning"}>
                  {account.recoveryEmailVerifiedAt ? "Verified" : "Not verified"}
                </Badge>
              </div>
            ) : (
              <div className="muted">Not set</div>
            )}
            {account.recoveryEmail && account.recoveryEmailVerifiedAt ? (
              <div className="small muted">Verified {formatDate(account.recoveryEmailVerifiedAt)}</div>
            ) : (
              <div className="small muted">Used for security notices. It cannot be used to sign in.</div>
            )}
          </div>
          <div className="row" style={{ gap: "0.5rem" }}>
            {account.recoveryEmail && !account.recoveryEmailVerifiedAt ? (
              <Button size="sm" variant="subtle" onClick={() => onStart("recovery", "verify")}>
                Verify
              </Button>
            ) : null}
            <Button size="sm" onClick={() => onStart("recovery", "change")}>
              {account.recoveryEmail ? "Change email" : "Add recovery email"}
            </Button>
          </div>
        </div>

        <p className="small muted" style={{ margin: 0 }}>
          Changing the owner email signs out every other session. A code is sent to the previous address and another to
          the new address; both must be entered.
        </p>
      </div>
    </Card>
  );
}

function AccountEmailDialog({
  request,
  account,
  onClose,
  onSaved,
  onSessionChange,
}: {
  request: EmailRequestState | null;
  account: AccountView | null;
  onClose: () => void;
  onSaved: () => void;
  onSessionChange?: (() => void) | undefined;
}) {
  const { notify } = useToast();
  const [email, setEmail] = useState("");
  const [step, setStep] = useState<"form" | "codes">("form");
  const [sent, setSent] = useState<EmailChangeRequestResult | null>(null);
  const [newCode, setNewCode] = useState("");
  const [previousCode, setPreviousCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    setEmail("");
    setStep("form");
    setSent(null);
    setNewCode("");
    setPreviousCode("");
    setError("");
    setNowTick(Date.now());
  }, [request?.type, request?.action]);

  useEffect(() => {
    if (!sent) return;
    const interval = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [sent]);

  if (!request || !account) return null;

  const typeLabel = request.type === "primary" ? "owner email" : "recovery email";
  const needsPrevious = Boolean(sent?.sent.some((entry) => entry.side === "previous"));
  const deliveryBlocked = !account.emailReady && !account.devCodeFallback;
  const secondsLeft = sent ? Math.max(0, Math.ceil((sent.expiresAt - nowTick) / 1000)) : 0;
  const expired = Boolean(sent) && secondsLeft <= 0;

  async function send() {
    if (!request) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<EmailChangeRequestResult>("/api/admin/account/email/request", {
        method: "POST",
        body: {
          type: request.type,
          action: request.action,
          ...(request.action === "change" ? { email: email.trim() } : {}),
        },
      });
      setSent(result);
      setStep("codes");
      setNewCode("");
      setPreviousCode("");
      setNowTick(Date.now());
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!request || !sent) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/admin/account/email/confirm", {
        method: "POST",
        body: {
          requestId: sent.requestId,
          code: newCode.trim(),
          ...(needsPrevious ? { previousCode: previousCode.trim() } : {}),
        },
      });
      notify(request.action === "verify" ? "Email verified" : "Email updated", "success");
      setSent(null);
      onSaved();
      if (request.type === "primary") onSessionChange?.();
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function cancelRequest() {
    if (sent) {
      try {
        await api("/api/admin/account/email/cancel", {
          method: "POST",
          body: { requestId: sent.requestId },
        });
      } catch {
        // The request expires on its own if it cannot be cancelled.
      }
    }
    setSent(null);
    onClose();
  }

  return (
    <Modal
      open
      title={
        request.action === "verify"
          ? `Verify ${typeLabel}`
          : request.type === "recovery" && !account.recoveryEmail
            ? "Add recovery email"
            : `Change ${typeLabel}`
      }
      onClose={onClose}
      footer={
        step === "form" ? (
          <>
            <Button variant="subtle" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => void send()}
              disabled={busy || deliveryBlocked || (request.action === "change" && !email.trim())}
            >
              {busy ? "Sending…" : "Send code"}
            </Button>
          </>
        ) : (
          <>
            <Button variant="subtle" onClick={() => void cancelRequest()} disabled={busy}>
              Cancel request
            </Button>
            <Button variant="subtle" onClick={() => void send()} disabled={busy}>
              Resend codes
            </Button>
            <Button
              variant="primary"
              onClick={() => void confirm()}
              disabled={busy || expired || !newCode || (needsPrevious && !previousCode)}
            >
              {busy ? "Verifying…" : request.action === "verify" ? "Verify email" : "Confirm change"}
            </Button>
          </>
        )
      }
    >
      {step === "form" ? (
        <div className="stack">
          <p style={{ margin: 0 }}>
            {request.action === "verify"
              ? `We will send a 6-digit code to ${request.type === "primary" ? account.email : account.recoveryEmail}. Enter it here to mark the address as verified.`
              : request.type === "primary"
                ? "Enter the new owner email. A code will be sent to your current address and another to the new address."
                : account.recoveryEmail
                  ? "Enter the new recovery email. A code will be sent to the current recovery address and another to the new address."
                  : "Enter a recovery email. A code will be sent to your owner email and another to the new recovery address."}
          </p>
          {request.action === "change" ? (
            <Field label="New email address" required>
              <TextInput
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                autoFocus
              />
            </Field>
          ) : null}
          {deliveryBlocked ? (
            <div className="callout callout-danger">Configure email delivery in Settings → Email before continuing.</div>
          ) : null}
          {error ? <div className="callout callout-danger">{error}</div> : null}
        </div>
      ) : (
        <div className="stack">
          <p style={{ margin: 0 }}>
            Codes were sent to{" "}
            {sent?.sent.map((entry, index) => (
              <span key={entry.side}>
                {index > 0 ? " and " : ""}
                <strong>{entry.address}</strong> ({entry.side === "previous" ? "previous address" : "new address"})
              </span>
            ))}
            . Both codes must be entered.
          </p>
          {sent?.devCodes ? (
            <div className="callout callout-warning">
              <strong>Development mode</strong>
              <div className="small" style={{ marginTop: "0.4rem" }}>
                Email delivery is off, so the codes are shown here:
                {sent.devCodes.previous ? (
                  <div>
                    Previous address code: <code className="inline-code">{sent.devCodes.previous}</code>
                  </div>
                ) : null}
                <div>
                  {sent.devCodes.previous ? "New address" : "Verification"} code:{" "}
                  <code className="inline-code">{sent.devCodes.new}</code>
                </div>
              </div>
            </div>
          ) : null}
          {needsPrevious ? (
            <Field label="Code sent to the previous address" required>
              <TextInput
                inputMode="numeric"
                maxLength={6}
                value={previousCode}
                onChange={(event) => setPreviousCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="000000"
                autoFocus
              />
            </Field>
          ) : null}
          <Field label={needsPrevious ? "Code sent to the new address" : "Verification code"} required>
            <TextInput
              inputMode="numeric"
              maxLength={6}
              value={newCode}
              onChange={(event) => setNewCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
              placeholder="000000"
              autoFocus={!needsPrevious}
            />
          </Field>
          <p className="small muted" style={{ margin: 0 }}>
            {expired ? "This request has expired. Resend the codes to try again." : `Codes expire in ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}.`}
          </p>
          {error ? <div className="callout callout-danger">{error}</div> : null}
        </div>
      )}
    </Modal>
  );
}

/* --------------------------------- email ---------------------------------- */

function EmailSettings({ data, onSaved }: { data: SettingsData; onSaved: () => void }) {
  const { notify } = useToast();
  const [form, setForm] = useState(data.email);
  const [saving, setSaving] = useState(false);
  const [testTo, setTestTo] = useState("");
  const [logs, setLogs] = useState<Array<{ id: string; to: string; subject: string; provider: string; status: string; error: string; createdAt: string }>>([]);

  useEffect(() => setForm(data.email), [data.email]);

  function update<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function loadLogs() {
    try {
      const result = await api<{ items: typeof logs }>("/api/admin/email-logs");
      setLogs(result.items);
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  useEffect(() => {
    void loadLogs();
  }, []);

  async function save() {
    setSaving(true);
    try {
      await api("/api/admin/settings/email", { method: "PUT", body: form });
      notify("Email settings saved", "success");
      onSaved();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setSaving(false);
    }
  }

  async function sendTest() {
    if (!testTo) return;
    try {
      await api("/api/admin/settings/email/test", { method: "POST", body: { to: testTo } });
      notify("Test email sent", "success");
      void loadLogs();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  const provider = form.provider as EmailProvider;
  const usesHttpApi = provider === "resend" || provider === "brevo" || provider === "mailgun" || provider === "postmark" || provider === "webhook";
  const usesFrom = provider !== "none";
  const usesSmtp = provider === "smtp";

  return (
    <>
      <Card title="Email provider" description="Used for magic links, one-time codes, and security alerts.">
        <Field label="Provider">
          <Select value={form.provider} onChange={(event) => update("provider", event.target.value)}>
            {EMAIL_PROVIDERS.map((value) => (
              <option key={value} value={value}>
                {value === "none" ? "None (disable email)" : value}
              </option>
            ))}
          </Select>
        </Field>
        {provider === "none" ? (
          <p className="small muted" style={{ marginBottom: 0 }}>
            Email delivery is disabled. Sign-in remains available with passkeys and recovery codes.
          </p>
        ) : null}
        {usesFrom ? (
          <div className="form-grid">
            <Field label="From name">
              <TextInput value={form.fromName} onChange={(event) => update("fromName", event.target.value)} />
            </Field>
            <Field label="From email">
              <TextInput type="email" value={form.fromEmail} onChange={(event) => update("fromEmail", event.target.value)} />
            </Field>
            <Field label="Reply-to">
              <TextInput value={form.replyTo} onChange={(event) => update("replyTo", event.target.value)} />
            </Field>
            {usesHttpApi ? (
              <Field label="API key" hint={provider === "webhook" ? "Optional bearer token." : "Leave masked to keep the stored secret."}>
                <TextInput value={form.apiKey} onChange={(event) => update("apiKey", event.target.value)} />
              </Field>
            ) : null}
            {provider === "mailgun" ? (
              <Field label="Mailgun domain" hint="Defaults to the from-email domain.">
                <TextInput value={form.domain} onChange={(event) => update("domain", event.target.value)} />
              </Field>
            ) : null}
          </div>
        ) : null}
        {provider === "cloudflare" ? (
          <p className="small muted" style={{ marginBottom: 0 }}>
            Uses the Worker&apos;s EMAIL binding. No API key is required; onboard the sending domain in Cloudflare Email Service.
          </p>
        ) : null}
        {provider === "webhook" ? (
          <Field label="Webhook endpoint">
            <TextInput value={form.endpoint} onChange={(event) => update("endpoint", event.target.value)} placeholder="https://example.com/send-email" />
          </Field>
        ) : null}
        {usesSmtp ? (
          <>
            <div className="form-grid">
              <Field label="SMTP host">
                <TextInput value={form.smtpHost} onChange={(event) => update("smtpHost", event.target.value)} />
              </Field>
              <Field label="SMTP port">
                <TextInput
                  type="number"
                  value={form.smtpPort}
                  onChange={(event) => update("smtpPort", Number(event.target.value))}
                />
              </Field>
              <Field label="SMTP username">
                <TextInput value={form.smtpUsername} onChange={(event) => update("smtpUsername", event.target.value)} />
              </Field>
              <Field label="SMTP password">
                <TextInput
                  type="password"
                  value={form.smtpPassword}
                  onChange={(event) => update("smtpPassword", event.target.value)}
                />
              </Field>
            </div>
            <Toggle checked={form.smtpSecure} onChange={(value) => update("smtpSecure", value)} label="Use implicit TLS" />
          </>
        ) : null}
        <div className="form-actions">
          <Button variant="primary" onClick={() => void save()} disabled={saving}>
            {saving ? "Saving…" : "Save email"}
          </Button>
        </div>
      </Card>

      {provider !== "none" ? (
        <Card title="Send a test email">
          <div className="row" style={{ alignItems: "flex-end" }}>
            <div style={{ flex: 1 }}>
              <Field label="Recipient">
                <TextInput type="email" value={testTo} onChange={(event) => setTestTo(event.target.value)} />
              </Field>
            </div>
            <Button icon={<Mail size={15} />} onClick={() => void sendTest()} disabled={!testTo}>
              Send test
            </Button>
          </div>
        </Card>
      ) : null}

      <Card title="Delivery log" actions={<Button size="sm" icon={<RefreshCw size={14} />} onClick={() => void loadLogs()}>Refresh</Button>}>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>To</th>
                <th>Subject</th>
                <th>Provider</th>
                <th>Status</th>
                <th>When</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="muted small">No deliveries logged.</td>
                </tr>
              ) : null}
              {logs.map((log) => (
                <tr key={log.id}>
                  <td>{log.to}</td>
                  <td className="small muted">{log.subject}</td>
                  <td className="small muted">{log.provider}</td>
                  <td>
                    <Badge tone={statusTone(log.status)}>{log.status}</Badge>
                  </td>
                  <td className="small muted">{formatDate(log.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

/* ----------------------------------- ai ----------------------------------- */

function AiSettings({ data, onSaved }: { data: SettingsData; onSaved: () => void }) {
  const { notify } = useToast();
  const [form, setForm] = useState(data.ai);
  const [saving, setSaving] = useState(false);
  const [models, setModels] = useState<AiModelView[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsWarning, setModelsWarning] = useState("");
  const provider = form.provider as AiProvider;
  const preset = AI_PROVIDER_PRESETS[provider];

  useEffect(() => setForm(data.ai), [data.ai]);

  function update<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function loadModels(target: AiProvider, refresh = false) {
    setModelsLoading(true);
    setModelsWarning("");
    try {
      const result = await api<{ models: AiModelView[]; warning: string }>(
        `/api/admin/ai/models?provider=${encodeURIComponent(target)}${refresh ? "&refresh=1" : ""}`,
      );
      setModels(result.models);
      setModelsWarning(result.warning);
    } catch (cause) {
      setModelsWarning(errorMessage(cause));
    } finally {
      setModelsLoading(false);
    }
  }

  useEffect(() => {
    void loadModels(provider);
  }, [provider]);

  function chooseProvider(next: AiProvider) {
    const previous = AI_PROVIDER_PRESETS[form.provider as AiProvider];
    const nextPreset = AI_PROVIDER_PRESETS[next];
    setForm((current) => ({
      ...current,
      provider: next,
      model: nextPreset.model,
      baseUrl: !current.baseUrl || current.baseUrl === previous.baseUrl ? nextPreset.baseUrl : current.baseUrl,
      systemPrompt:
        !current.systemPrompt || current.systemPrompt === previous.systemPrompt
          ? nextPreset.systemPrompt
          : current.systemPrompt,
    }));
  }

  async function save() {
    setSaving(true);
    try {
      await api("/api/admin/settings/ai", { method: "PUT", body: form });
      notify("AI settings saved", "success");
      onSaved();
      void loadModels(provider, true);
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card title="AI provider" description={data.capabilities.ai ? "Workers AI binding detected. Other providers use your encrypted API key." : "Bind Workers AI or add a provider API key."}>
      <div className="form-grid">
        <Field label="Provider">
          <Select value={form.provider} onChange={(event) => chooseProvider(event.target.value as AiProvider)}>
            {AI_PROVIDERS.map((value) => (
              <option key={value} value={value}>
                {AI_PROVIDER_PRESETS[value].label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Model" hint="Live list from the selected provider. Refresh after changing the API key.">
          <div className="row" style={{ alignItems: "center" }}>
            <div style={{ flex: 1 }}>
              <Select value={form.model} onChange={(event) => update("model", event.target.value)}>
                {form.model && !models.some((model) => model.id === form.model) ? (
                  <option value={form.model}>{form.model}</option>
                ) : null}
                {models.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.label === model.id ? model.id : `${model.label} — ${model.id}`}
                  </option>
                ))}
              </Select>
            </div>
            <Button size="sm" icon={<RefreshCw size={14} />} onClick={() => void loadModels(provider, true)} disabled={modelsLoading}>
              {modelsLoading ? "Loading…" : "Refresh"}
            </Button>
          </div>
        </Field>
      </div>
      {modelsWarning ? <p className="small muted">{modelsWarning}</p> : null}
      {provider !== "workers-ai" ? (
        <Field label="API key" hint={preset.apiKeyHint}>
          <TextInput value={form.apiKey} onChange={(event) => update("apiKey", event.target.value)} placeholder="Paste the provider API key" />
        </Field>
      ) : null}
      {provider === "openai" || provider === "gemini" ? (
        <Field label="Base URL" hint={preset.baseUrlHint}>
          <TextInput value={form.baseUrl} onChange={(event) => update("baseUrl", event.target.value)} placeholder={preset.baseUrl} />
        </Field>
      ) : null}
      <Field label="System prompt" hint="Pre-filled with a CFPress-optimized prompt. Appended to every AI generation request.">
        <TextArea value={form.systemPrompt} onChange={(event) => update("systemPrompt", event.target.value)} rows={5} />
      </Field>
      <div className="form-actions">
        <Button variant="primary" onClick={() => void save()} disabled={saving}>
          {saving ? "Saving…" : "Save AI settings"}
        </Button>
      </div>
    </Card>
  );
}

/* --------------------------------- backup --------------------------------- */

function BackupSettings() {
  const { notify } = useToast();
  const status = useAsync(() => api<{ stats: Record<string, number>; backups: BackupItem[] }>("/api/admin/backup"));
  const [busy, setBusy] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<BackupItem | null>(null);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  async function snapshot() {
    setBusy("snapshot");
    try {
      await api("/api/admin/backup/snapshot", { method: "POST", body: { label: "manual" } });
      notify("Snapshot created", "success");
      status.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function restore() {
    if (!restoreFile) return;
    setBusy("restore");
    try {
      const form = new FormData();
      form.append("file", restoreFile);
      const result = await apiSensitive<{ tables: number; rows: number; media: number }>("/api/admin/backup/restore", {
        method: "POST",
        raw: form,
      });
      notify(`Restored ${result.tables} tables, ${result.rows} rows, ${result.media} media files`, "success");
      setRestoreFile(null);
      status.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function restoreSnapshot(id: string) {
    setBusy(`restore-${id}`);
    try {
      await apiSensitive(`/api/admin/backup/restore-snapshot/${id}`, { method: "POST" });
      notify("Snapshot restored", "success");
      status.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!toDelete) return;
    try {
      await api(`/api/admin/backup/snapshot/${toDelete.id}`, { method: "DELETE" });
      notify("Snapshot deleted", "success");
      setToDelete(null);
      status.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  return (
    <>
      <Card title="Export" description="Download a portable backup of content, media, users, plugins, and plugin data.">
        <div className="row">
          <Button icon={<Download size={15} />} onClick={() => downloadUrl("/api/admin/backup/export?format=zip", "cfpress-backup.zip")}>
            Export ZIP
          </Button>
          <Button
            icon={<Download size={15} />}
            onClick={() => downloadUrl("/api/admin/backup/export?format=json", "cfpress-backup.json")}
          >
            Export JSON
          </Button>
          <Button icon={<CloudUpload size={15} />} onClick={() => void snapshot()} disabled={busy === "snapshot"}>
            {busy === "snapshot" ? "Snapshotting…" : "Create snapshot"}
          </Button>
        </div>
      </Card>

      <Card title="Restore" description="Restore from a .zip or .cfpress-backup.json export.">
        <div className="row" style={{ alignItems: "flex-end" }}>
          <div style={{ flex: 1 }}>
            <Field label="Backup file">
              <TextInput readOnly value={restoreFile?.name ?? ""} placeholder="Choose a backup file" onClick={() => fileInput.current?.click()} />
            </Field>
          </div>
          <Button onClick={() => fileInput.current?.click()} icon={<Upload size={15} />}>
            Choose
          </Button>
          <Button variant="danger" onClick={() => void restore()} disabled={!restoreFile || busy === "restore"}>
            {busy === "restore" ? "Restoring…" : "Restore"}
          </Button>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept=".zip,.json"
          hidden
          onChange={(event) => {
            setRestoreFile(event.target.files?.[0] ?? null);
            event.target.value = "";
          }}
        />
        <p className="small muted">Restoring overwrites existing tables. Published pages are re-rendered afterwards.</p>
      </Card>

      <Card title="Snapshots" actions={<Button size="sm" icon={<RefreshCw size={14} />} onClick={status.reload}>Refresh</Button>}>
        {status.loading ? <Spinner label="Loading snapshots" /> : null}
        {status.data ? (
          status.data.backups.length === 0 ? (
            <p className="muted small">No snapshots yet.</p>
          ) : (
            <div className="stack">
              {status.data.backups.map((item) => (
                <div key={item.id} className="row" style={{ justifyContent: "space-between" }}>
                  <div>
                    <div className="small">
                      <Badge tone={statusTone(item.status)}>{item.status}</Badge> {item.kind}
                    </div>
                    <div className="small muted">
                      {formatDate(item.createdAt)} · {formatBytes(item.sizeBytes)}
                    </div>
                  </div>
                  <div className="row" style={{ gap: "0.25rem" }}>
                    <Button size="sm" onClick={() => void restoreSnapshot(item.id)} disabled={busy === `restore-${item.id}`}>
                      Restore
                    </Button>
                    <IconButton label="Delete snapshot" className="is-danger" onClick={() => setToDelete(item)}>
                      <Trash2 size={15} />
                    </IconButton>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : null}
      </Card>

      <ConfirmDialog
        open={Boolean(toDelete)}
        title="Delete snapshot?"
        message="This removes the stored snapshot from KV."
        confirmLabel="Delete"
        onConfirm={() => void remove()}
        onClose={() => setToDelete(null)}
      />
    </>
  );
}

/* --------------------------------- updates -------------------------------- */

function UpdateConfigForm({ config, onSaved }: { config: UpdateConfigView; onSaved: () => void }) {
  const { notify } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState({
    manifestBaseUrl: config.manifestBaseUrl,
    autoMinor: config.autoMinor,
    cloudflareAccountId: config.cloudflareAccountId,
    cloudflareApiToken: "",
    workerName: config.workerName,
  });
  const tokenConfigured = config.cloudflareApiToken !== "" && config.cloudflareApiToken !== "••••••••";

  async function save() {
    setBusy("save");
    try {
      const body = {
        manifestBaseUrl: form.manifestBaseUrl,
        autoMinor: form.autoMinor,
        cloudflareAccountId: form.cloudflareAccountId,
        cloudflareApiToken: form.cloudflareApiToken && form.cloudflareApiToken !== "••••••••" ? form.cloudflareApiToken : config.cloudflareApiToken,
        workerName: form.workerName,
      };
      await api("/api/admin/settings/update", { method: "PUT", body });
      notify("Update configuration saved", "success");
      onSaved();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card title="Auto-update configuration" description="Enable automatic minor/patch updates and configure Cloudflare deployment for the self-updater.">
      <Field label="Manifest base URL">
        <TextInput
          value={form.manifestBaseUrl}
          onChange={(e) => setForm({ ...form, manifestBaseUrl: e.target.value })}
          placeholder="https://codenexium.com"
          disabled={busy === "save"}
        />
        <p className="small muted">Base URL for release.json and artifact downloads (default: https://codenexium.com)</p>
      </Field>
      <Field label="Auto minor/patch updates">
        <Toggle
          checked={form.autoMinor}
          onChange={(checked) => setForm({ ...form, autoMinor: checked })}
          label="Enable"
          hint="Automatically install minor & security patch releases via daily Cron"
          disabled={busy === "save"}
        />
      </Field>
      <Field label="Cloudflare Account ID">
        <TextInput
          value={form.cloudflareAccountId}
          onChange={(e) => setForm({ ...form, cloudflareAccountId: e.target.value })}
          placeholder="abc123..."
          disabled={busy === "save"}
        />
        <p className="small muted">Required for automated deployments via Workers REST API</p>
      </Field>
      <Field label="Cloudflare API Token">
        {tokenConfigured ? (
          <div className="row" style={{ alignItems: "center", gap: "0.5rem" }}>
            <Badge tone="success">Token configured</Badge>
            <Button variant="ghost" size="sm" onClick={() => setForm({ ...form, cloudflareApiToken: "" })} disabled={busy === "save"}>
              Change
            </Button>
          </div>
        ) : (
          <TextInput
            type="password"
            value={form.cloudflareApiToken}
            onChange={(e) => setForm({ ...form, cloudflareApiToken: e.target.value })}
            placeholder="Enter API token (starts with cf_...)"
            disabled={busy === "save"}
          />
        )}
        <p className="small muted">Token with Account &gt; Workers Scripts &gt; Edit permissions. Value is encrypted at rest.</p>
      </Field>
      <Field label="Worker name">
        <TextInput
          value={form.workerName}
          onChange={(e) => setForm({ ...form, workerName: e.target.value })}
          placeholder="cfpress"
          disabled={busy === "save"}
        />
        <p className="small muted">The name of the Worker to deploy (defaults to the Worker name in wrangler.jsonc)</p>
      </Field>
      <div className="row" style={{ marginTop: "0.75rem", justifyContent: "flex-end" }}>
        <Button variant="primary" onClick={save} disabled={busy === "save"}>
          {busy === "save" ? "Saving…" : "Save configuration"}
        </Button>
      </div>
    </Card>
  );
}

function UpdateSettings() {
  const { notify } = useToast();
  const status = useAsync(() => api<UpdateStatusView>("/api/admin/update"));
  const settings = useAsync(() => api<SettingsData>("/api/admin/settings"), []);
  const [check, setCheck] = useState<UpdateCheckView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [customUrl, setCustomUrl] = useState("");
  const [applyManifest, setApplyManifest] = useState<ReleaseManifestView | null>(null);

  async function checkNow() {
    setBusy("check");
    try {
      const result = await api<UpdateCheckView>("/api/admin/update/check");
      setCheck(result);
      notify(result.updateAvailable ? `Update ${result.manifest.version} available` : "You are up to date", "success");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function checkUrl() {
    if (!customUrl) return;
    setBusy("check-url");
    try {
      const result = await api<UpdateCheckView>("/api/admin/update/check-url", { method: "POST", body: { url: customUrl } });
      setCheck(result);
      notify(result.updateAvailable ? `Update ${result.manifest.version} available` : "No update at that URL", "success");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function apply() {
    if (!applyManifest) return;
    setBusy("apply");
    try {
      const result = await apiSensitive<{ fromVersion: string; toVersion: string; migrations: number }>("/api/admin/update/apply", {
        method: "POST",
        body: { manifest: applyManifest, confirm: true },
      });
      notify(`Updated ${result.fromVersion} → ${result.toVersion} (${result.migrations} migrations)`, "success");
      setApplyManifest(null);
      setCheck(null);
      status.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  async function rollback(updateId: string) {
    setBusy(`rollback-${updateId}`);
    try {
      await apiSensitive("/api/admin/update/rollback", { method: "POST", body: { updateId } });
      notify("Rolled back", "success");
      status.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(null);
    }
  }

  if (status.loading && !status.data) return <Spinner label="Loading update status" />;
  if (status.error) return <ErrorState message={status.error} onRetry={status.reload} />;
  if (!status.data) return null;
  if (settings.loading && !settings.data) return <Spinner label="Loading settings" />;
  if (settings.error) return <ErrorState message={settings.error} onRetry={settings.reload} />;
  if (!settings.data) return null;

  return (
    <>
      <UpdateConfigForm config={settings.data.update} onSaved={() => { status.reload(); settings.reload(); }} />
      <Card title="Update status">
        <div className="row" style={{ justifyContent: "space-between", marginBottom: "0.75rem" }}>
          <div>
            <div className="small muted">Current version</div>
            <strong style={{ fontSize: "1.2rem" }}>{status.data.currentVersion}</strong>
          </div>
          <div>
            <div className="small muted">Cloudflare deploy</div>
            <Badge tone={status.data.cloudflareConfigured ? "success" : "warning"}>
              {status.data.cloudflareConfigured ? "Configured" : "Not configured"}
            </Badge>
          </div>
          <div>
            <div className="small muted">Auto minor/patch</div>
            <Badge tone={status.data.autoMinor ? "success" : "neutral"}>{status.data.autoMinor ? "On" : "Off"}</Badge>
          </div>
        </div>
        <p className="small muted">Manifest: {status.data.manifestUrl}</p>
        <div className="row" style={{ marginTop: "0.75rem" }}>
          <Button icon={<RefreshCw size={15} />} onClick={() => void checkNow()} disabled={busy === "check"}>
            {busy === "check" ? "Checking…" : "Check for updates"}
          </Button>
        </div>
        <div className="row" style={{ marginTop: "0.75rem", alignItems: "flex-end" }}>
          <div style={{ flex: 1 }}>
            <Field label="Check a custom manifest URL">
              <TextInput value={customUrl} onChange={(event) => setCustomUrl(event.target.value)} placeholder="https://example.com/release.json" />
            </Field>
          </div>
          <Button onClick={() => void checkUrl()} disabled={!customUrl || busy === "check-url"}>
            Check URL
          </Button>
        </div>
        {check ? (
          <div className={`callout ${check.updateAvailable ? "callout-info" : ""}`} style={{ marginTop: "0.75rem" }}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <div>
                <strong>{check.updateAvailable ? `v${check.manifest.version} available` : "No update available"}</strong>
                <div className="small muted">
                  Type: {check.updateType} · min version {check.manifest.min_version || "—"}
                </div>
                {check.manifest.changelog ? <p className="small" style={{ marginTop: "0.35rem" }}>{check.manifest.changelog}</p> : null}
              </div>
              {check.updateAvailable ? (
                <Button variant="primary" onClick={() => setApplyManifest(check.manifest)}>
                  Update now
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </Card>

      <Card title="Update history">
        {status.data.history.length === 0 ? <p className="muted small">No updates recorded.</p> : null}
        <div className="stack">
          {status.data.history.map((item) => (
            <div key={item.id} className="row" style={{ justifyContent: "space-between" }}>
              <div>
                <div className="small">
                  <Badge tone={statusTone(item.status)}>{item.status}</Badge> {item.fromVersion} → {item.toVersion}
                </div>
                <div className="small muted">{formatDate(item.createdAt)}</div>
                {item.changelog ? <div className="small muted">{item.changelog}</div> : null}
              </div>
              <Button size="sm" onClick={() => void rollback(item.id)} disabled={busy === `rollback-${item.id}`}>
                {busy === `rollback-${item.id}` ? "Rolling back…" : "Rollback"}
              </Button>
            </div>
          ))}
        </div>
      </Card>

      <ConfirmDialog
        open={Boolean(applyManifest)}
        title={`Update to ${applyManifest?.version ?? ""}?`}
        message="CFPress creates a pre-update snapshot, verifies checksums, deploys the Worker, runs migrations, and re-publishes content."
        confirmLabel="Update now"
        tone="primary"
        onConfirm={() => void apply()}
        onClose={() => setApplyManifest(null)}
      />
    </>
  );
}

/* ---------------------------------- keys ---------------------------------- */

function ApiKeySettings() {
  const { notify } = useToast();
  const data = useAsync(() => api<{ items: ApiKeyView[]; availableScopes: string[] }>("/api/admin/api-keys"));
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["content:read"]);
  const [created, setCreated] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const imageData = useAsync(() => api<ImageProvidersView>("/api/admin/settings/image-providers"), []);
  const [imageBusy, setImageBusy] = useState(false);
  const [imageForm, setImageForm] = useState<ImageProvidersView>({
    unsplash: { enabled: false, apiKey: "" },
    pexels: { enabled: false, apiKey: "" },
    pixabay: { enabled: false, apiKey: "" },
  });

  useEffect(() => {
    if (imageData.data) setImageForm(imageData.data);
  }, [imageData.data]);

  async function saveImageProviders() {
    setImageBusy(true);
    try {
      await api("/api/admin/settings/image-providers", {
        method: "PUT",
        body: imageForm,
      });
      imageData.reload();
      notify("Image provider settings saved", "success");
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setImageBusy(false);
    }
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || scopes.length === 0) return;
    setBusy(true);
    try {
      const result = await apiSensitive<{ key: string; name: string }>("/api/admin/api-keys", {
        method: "POST",
        body: { name, scopes },
      });
      setCreated(result.key);
      setName("");
      notify("API key created", "success");
      data.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    try {
      await apiSensitive(`/api/admin/api-keys/${id}`, { method: "DELETE" });
      notify("API key revoked", "success");
      data.reload();
    } catch (cause) {
      notify(errorMessage(cause), "danger");
    }
  }

  return (
    <>
      <Card title="Create an API key" description="Used for MCP, automation, and scoped integrations.">
        <form onSubmit={create}>
          <Field label="Key name" required>
            <TextInput value={name} onChange={(event) => setName(event.target.value)} placeholder="MCP agent" required />
          </Field>
          <Field label="Scopes">
            <div className="row" style={{ gap: "0.5rem" }}>
              {(data.data?.availableScopes ?? []).map((scope) => {
                const checked = scopes.includes(scope);
                return (
                  <label key={scope} className="row" style={{ gap: "0.3rem", fontSize: "0.78rem" }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(event) =>
                        setScopes((current) =>
                          event.target.checked ? [...current, scope] : current.filter((value) => value !== scope),
                        )
                      }
                    />
                    {scope}
                  </label>
                );
              })}
            </div>
          </Field>
          <div className="form-actions">
            <Button type="submit" variant="primary" icon={<Plus size={15} />} disabled={busy || !name.trim()}>
              {busy ? "Creating…" : "Create key"}
            </Button>
          </div>
        </form>
        {created ? (
          <div className="callout callout-warning" style={{ marginTop: "0.75rem" }}>
            <p style={{ marginBottom: "0.35rem" }}>Copy this key now. It is shown only once.</p>
            <pre className="plugin-manifest-pre" style={{ maxHeight: 120 }}>{created}</pre>
          </div>
        ) : null}
      </Card>

      <Card title="API keys" actions={<Button size="sm" icon={<RefreshCw size={14} />} onClick={data.reload}>Refresh</Button>}>
        {data.loading ? <Spinner label="Loading keys" /> : null}
        {data.data && data.data.items.length === 0 ? <p className="muted small">No API keys yet.</p> : null}
        <div className="stack">
          {data.data?.items.map((item) => (
            <div key={item.id} className="row" style={{ justifyContent: "space-between" }}>
              <div>
                <div className="small">
                  <strong>{item.name}</strong> <span className="inline-code">{item.prefix}…</span>{" "}
                  <Badge tone={item.revoked ? "danger" : "success"}>{item.revoked ? "revoked" : "active"}</Badge>
                </div>
                <div className="small muted">{item.scopes.join(", ")}</div>
                <div className="small muted">
                  Created {formatDate(item.createdAt)} · last used {formatDate(item.lastUsedAt)}
                </div>
              </div>
              {!item.revoked ? (
                <IconButton label="Revoke" className="is-danger" onClick={() => void revoke(item.id)}>
                  <Trash2 size={15} />
                </IconButton>
              ) : null}
            </div>
          ))}
        </div>
      </Card>

      {imageData.data ? (
        <Card title="Image provider keys" description="Import photos from Unsplash, Pexels, and Pixabay into the media library and AI Builder." actions={<Button size="sm" icon={<RefreshCw size={14} />} onClick={imageData.reload}>Refresh</Button>}>
          <div className="stack">
            {Object.entries(imageForm).map(([provider, value]) => (
              <Field key={provider} label={provider.charAt(0).toUpperCase() + provider.slice(1)} hint="API key from the provider dashboard">
                <div className="row" style={{ gap: "0.5rem", alignItems: "center" }}>
                  <Toggle
                    checked={value.enabled}
                    onChange={(checked) => setImageForm({ ...imageForm, [provider]: { ...value, enabled: checked } })}
                    label={value.enabled ? "Enabled" : "Disabled"}
                  />
                  <TextInput
                    value={value.apiKey}
                    onChange={(event) => setImageForm({ ...imageForm, [provider]: { ...value, apiKey: event.target.value } })}
                    placeholder="Provider API key"
                    style={{ flex: 1 }}
                  />
                </div>
              </Field>
            ))}
            <div className="form-actions">
              <Button variant="primary" onClick={() => void saveImageProviders()} disabled={imageBusy}>
                {imageBusy ? "Saving…" : "Save image providers"}
              </Button>
              <p className="small muted">Keys are used server-side to search and import images. They are masked in responses.</p>
            </div>
          </div>
        </Card>
      ) : null}
    </>
  );
}
