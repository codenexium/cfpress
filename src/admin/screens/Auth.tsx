import { useEffect, useState, type FormEvent } from "react";
import { KeyRound, Mail, ShieldCheck, Sparkles, Wand2 } from "lucide-react";
import { api, errorMessage } from "../api";
import type { ProvidersInfo } from "../types";
import { Button, Field, Select, Tabs, TextInput } from "../ui";

function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 40 40" aria-hidden="true" style={{ width: 38, height: 38 }}>
      <rect width="40" height="40" rx="10" fill="#4F46E5" />
      <path d="M13 12h11a5 5 0 0 1 0 10h-6l-5 5V12Z" fill="#fff" />
      <circle cx="27" cy="27" r="3" fill="#A5B4FC" />
    </svg>
  );
}

export function AuthBrand() {
  return (
    <div className="auth-brand">
      <BrandMark />
      <div>
        <div style={{ fontWeight: 700, letterSpacing: "-0.02em", fontSize: "1.05rem" }}>CFPress</div>
        <div className="small muted">Cloudflare-native publishing</div>
      </div>
    </div>
  );
}

/* ---------------------------------- setup --------------------------------- */

export function SetupScreen({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState({
    setupToken: "",
    siteName: "My CFPress Site",
    siteTagline: "",
    adminEmail: "",
    adminName: "Site Owner",
    siteUrl: "",
    businessType: "",
    country: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/setup", { method: "POST", body: form });
      onDone();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <AuthBrand />
        <h1 className="auth-title">Set up CFPress</h1>
        <p className="auth-subtitle">
          Enter the <span className="inline-code">SETUP_TOKEN</span> you configured as a Worker secret to create the
          owner account.
        </p>
        {error ? <div className="callout callout-danger">{error}</div> : null}
        <form onSubmit={submit}>
          <Field label="Setup token" required hint="The SETUP_TOKEN Worker secret.">
            <TextInput
              value={form.setupToken}
              onChange={(event) => update("setupToken", event.target.value)}
              required
              autoComplete="off"
              placeholder="Paste setup token"
            />
          </Field>
          <Field label="Site name" required>
            <TextInput value={form.siteName} onChange={(event) => update("siteName", event.target.value)} required />
          </Field>
          <div className="form-grid">
            <Field label="Owner email" required>
              <TextInput
                type="email"
                value={form.adminEmail}
                onChange={(event) => update("adminEmail", event.target.value)}
                required
                autoComplete="email"
              />
            </Field>
            <Field label="Owner name">
              <TextInput value={form.adminName} onChange={(event) => update("adminName", event.target.value)} />
            </Field>
          </div>
          <Field label="Tagline">
            <TextInput value={form.siteTagline} onChange={(event) => update("siteTagline", event.target.value)} />
          </Field>
          <div className="form-grid">
            <Field label="Business type" hint="Used by AI for context.">
              <TextInput
                value={form.businessType}
                onChange={(event) => update("businessType", event.target.value)}
                placeholder="Studio, agency, store…"
              />
            </Field>
            <Field label="Country">
              <TextInput value={form.country} onChange={(event) => update("country", event.target.value)} />
            </Field>
          </div>
          <Field label="Public site URL" hint="Optional. Defaults to this Worker's URL.">
            <TextInput
              type="url"
              value={form.siteUrl}
              onChange={(event) => update("siteUrl", event.target.value)}
              placeholder="https://example.com"
            />
          </Field>
          <div className="form-actions">
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? "Setting up…" : "Create site"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

/* ---------------------------------- login --------------------------------- */

type LoginMode = "magic" | "otp" | "recovery" | "passkey";

export function LoginScreen({ siteName, onDone }: { siteName: string; onDone: () => void }) {
  const [mode, setMode] = useState<LoginMode>("otp");
  const [providers, setProviders] = useState<ProvidersInfo | null>(null);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"collect" | "sent">("collect");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    api<ProvidersInfo>("/api/auth/providers")
      .then(setProviders)
      .catch(() => setProviders(null));
  }, []);

  const emailEnabled = providers?.email ?? true;
  const passkeysEnabled = providers?.passkeys ?? false;

  function resetFeedback() {
    setError(null);
    setInfo(null);
  }

  async function requestMagic(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    resetFeedback();
    try {
      const result = await api<{ message: string }>("/api/auth/magic/request", {
        method: "POST",
        body: { email },
      });
      setInfo(result.message || "Check your inbox for a sign-in link.");
      setStep("sent");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function requestOtp(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    resetFeedback();
    try {
      const result = await api<{ message: string }>("/api/auth/otp/request", {
        method: "POST",
        body: { email },
      });
      setInfo(result.message || "We sent a 6-digit code to your email.");
      setStep("sent");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function verifyOtp(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    resetFeedback();
    try {
      await api("/api/auth/otp/verify", { method: "POST", body: { email, code } });
      onDone();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function verifyRecovery(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    resetFeedback();
    try {
      await api("/api/auth/recovery/verify", { method: "POST", body: { email, code } });
      onDone();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function passkeyLogin() {
    setBusy(true);
    resetFeedback();
    try {
      const { startAuthentication } = await import("@simplewebauthn/browser");
      const options = await api<{ challengeId: string; options: Parameters<typeof startAuthentication>[0]["optionsJSON"] }>(
        "/api/auth/passkey/login/options",
        { method: "POST", body: { ...(email ? { email } : {}) } },
      );
      const response = await startAuthentication({ optionsJSON: options.options });
      await api("/api/auth/passkey/login/verify", {
        method: "POST",
        body: { challengeId: options.challengeId, response },
      });
      onDone();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <AuthBrand />
        <h1 className="auth-title">Sign in</h1>
        <p className="auth-subtitle">Welcome back to {siteName || "CFPress"}.</p>

        {error ? <div className="callout callout-danger">{error}</div> : null}
        {info ? <div className="callout callout-info">{info}</div> : null}

        <Tabs
          value={mode}
          onChange={(value) => {
            setMode(value);
            setStep("collect");
            setCode("");
            resetFeedback();
          }}
          tabs={[
            { value: "otp", label: "Email code" },
            { value: "magic", label: "Magic link" },
            ...(passkeysEnabled ? [{ value: "passkey" as const, label: "Passkey" }] : []),
            { value: "recovery", label: "Recovery" },
          ]}
        />

        {mode === "magic" ? (
          <form onSubmit={requestMagic}>
            <Field label="Email" required>
              <TextInput
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
                autoComplete="email"
              />
            </Field>
            <Button type="submit" variant="primary" icon={<Mail size={16} />} disabled={busy || !emailEnabled}>
              {busy ? "Sending…" : "Email me a link"}
            </Button>
            {!emailEnabled ? <p className="field-hint">Email is not configured. Use a passkey or recovery code.</p> : null}
          </form>
        ) : null}

        {mode === "otp" ? (
          step === "collect" ? (
            <form onSubmit={requestOtp}>
              <Field label="Email" required>
                <TextInput
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                  autoComplete="email"
                />
              </Field>
              <Button type="submit" variant="primary" icon={<Mail size={16} />} disabled={busy || !emailEnabled}>
                {busy ? "Sending…" : "Send code"}
              </Button>
            </form>
          ) : (
            <form onSubmit={verifyOtp}>
              <Field label="6-digit code" required>
                <TextInput
                  value={code}
                  onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                  required
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="000000"
                  style={{ letterSpacing: "0.35em", fontSize: "1.1rem" }}
                />
              </Field>
              <div className="row">
                <Button type="submit" variant="primary" disabled={busy || code.length !== 6}>
                  {busy ? "Verifying…" : "Verify & sign in"}
                </Button>
                <Button type="button" variant="ghost" onClick={() => setStep("collect")}>
                  Use another email
                </Button>
              </div>
            </form>
          )
        ) : null}

        {mode === "recovery" ? (
          <form onSubmit={verifyRecovery}>
            <Field label="Email" required>
              <TextInput
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
                autoComplete="email"
              />
            </Field>
            <Field label="Recovery code" required hint="One of the single-use codes generated during setup.">
              <TextInput
                value={code}
                onChange={(event) => setCode(event.target.value)}
                required
                autoComplete="off"
                placeholder="XXXX-XXXX"
              />
            </Field>
            <Button type="submit" variant="primary" icon={<ShieldCheck size={16} />} disabled={busy}>
              {busy ? "Verifying…" : "Use recovery code"}
            </Button>
          </form>
        ) : null}

        {mode === "passkey" ? (
          <div className="auth-actions">
            <Field label="Email (optional)" hint="Leave blank to use a discoverable passkey.">
              <TextInput
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="email"
              />
            </Field>
            <Button type="button" variant="primary" icon={<KeyRound size={16} />} disabled={busy} onClick={passkeyLogin}>
              {busy ? "Waiting for passkey…" : "Sign in with a passkey"}
            </Button>
          </div>
        ) : null}

        <div className="auth-divider">
          <Sparkles size={13} /> Secure, passwordless access
        </div>
        <p className="small muted">
          Passkeys, one-time codes, magic links, and recovery codes. No passwords stored. <Wand2 size={13} />
        </p>
      </div>
    </div>
  );
}

export function SetupBusinessTypeSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">Select…</option>
      <option value="agency">Agency / studio</option>
      <option value="local-business">Local business</option>
      <option value="ecommerce">Ecommerce</option>
      <option value="saas">SaaS</option>
      <option value="portfolio">Portfolio</option>
      <option value="blog">Blog / publication</option>
      <option value="nonprofit">Nonprofit</option>
      <option value="other">Other</option>
    </Select>
  );
}
