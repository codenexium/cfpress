import type { Env } from "../env";
import { APP_NAME, APP_VENDOR } from "../../shared/constants";
import type { EmailConfig } from "../../shared/schemas";
import { randomId, utf8 } from "../lib/crypto";
import { getEmailConfig, siteName } from "./settings";
import { now, run } from "../db/client";

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  kind?: string;
  metadata?: Record<string, unknown>;
}

export interface EmailResult {
  ok: boolean;
  provider: string;
  id: string;
  error?: string;
}

function toBase64(value: string): string {
  const bytes = utf8(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function encodeHeader(value: string): string {
  if (/^[\x20-\x7E]*$/.test(value)) return value;
  return `=?UTF-8?B?${toBase64(value)}?=`;
}

function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function logDelivery(
  env: Env,
  message: EmailMessage,
  provider: string,
  status: "sent" | "failed",
  error = "",
): Promise<void> {
  await run(
    env.DB,
    `INSERT INTO email_logs (id, to_email, subject, provider, status, error, metadata, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    randomId("eml"),
    message.to,
    message.subject,
    provider,
    status,
    error.slice(0, 1000),
    JSON.stringify({ kind: message.kind ?? "transactional", ...(message.metadata ?? {}) }),
    now(),
  );
}

async function sendCloudflare(env: Env, config: EmailConfig, message: EmailMessage): Promise<void> {
  if (!env.EMAIL) throw new Error("Cloudflare EMAIL binding is not configured");
  await env.EMAIL.send({
    from: config.fromName ? { email: config.fromEmail, name: config.fromName } : config.fromEmail,
    to: message.to,
    subject: message.subject,
    html: message.html,
    text: message.text ?? htmlToText(message.html),
    ...(message.replyTo || config.replyTo ? { replyTo: message.replyTo || config.replyTo } : {}),
  });
}

async function sendHttp(_env: Env, config: EmailConfig, message: EmailMessage): Promise<void> {
  const text = message.text ?? htmlToText(message.html);
  const from = config.fromName ? `${config.fromName} <${config.fromEmail}>` : config.fromEmail;
  let url = config.endpoint;
  let headers: Record<string, string> = { "content-type": "application/json" };
  let body: unknown;

  switch (config.provider) {
    case "resend":
      url ||= "https://api.resend.com/emails";
      headers.authorization = `Bearer ${config.apiKey}`;
      body = { from, to: [message.to], subject: message.subject, html: message.html, text, reply_to: message.replyTo || config.replyTo || undefined };
      break;
    case "brevo":
      url ||= "https://api.brevo.com/v3/smtp/email";
      headers["api-key"] = config.apiKey;
      body = {
        sender: { email: config.fromEmail, name: config.fromName },
        to: [{ email: message.to }],
        subject: message.subject,
        htmlContent: message.html,
        textContent: text,
        replyTo: message.replyTo || config.replyTo ? { email: message.replyTo || config.replyTo } : undefined,
      };
      break;
    case "mailgun": {
      const domain = config.domain || config.fromEmail.split("@")[1] || "";
      url ||= `https://api.mailgun.net/v3/${domain}/messages`;
      headers.authorization = `Basic ${btoa(`api:${config.apiKey}`)}`;
      headers["content-type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams({ from, to: message.to, subject: message.subject, html: message.html, text });
      break;
    }
    case "postmark":
      url ||= "https://api.postmarkapp.com/email";
      headers["x-postmark-server-token"] = config.apiKey;
      body = { From: from, To: message.to, Subject: message.subject, HtmlBody: message.html, TextBody: text, ReplyTo: message.replyTo || config.replyTo || undefined };
      break;
    case "webhook":
      if (!url) throw new Error("Webhook email endpoint is not configured");
      if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;
      body = { from, to: message.to, subject: message.subject, html: message.html, text, replyTo: message.replyTo || config.replyTo || undefined };
      break;
    default:
      throw new Error(`HTTP email provider ${config.provider} is not supported`);
  }

  if (!url) throw new Error("Email endpoint is not configured");
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: body instanceof URLSearchParams ? body.toString() : JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Email API returned ${response.status}: ${detail.slice(0, 500)}`);
  }
}

interface SmtpSocket {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close(): Promise<void>;
  startTls?(): SmtpSocket;
}

class SmtpClient {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private buffer = "";
  private decoder = new TextDecoder();

  constructor(private socket: SmtpSocket) {
    this.reader = socket.readable.getReader();
    this.writer = socket.writable.getWriter();
  }

  private async readResponse(): Promise<string> {
    for (;;) {
      const newline = this.buffer.indexOf("\r\n");
      if (newline >= 0) {
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 2);
        if (/^\d{3}-/.test(line)) continue;
        return line;
      }
      const { value, done } = await this.reader.read();
      if (done) throw new Error("SMTP connection closed unexpectedly");
      this.buffer += this.decoder.decode(value, { stream: true });
    }
  }

  async expect(code: string): Promise<string> {
    const response = await this.readResponse();
    if (!response.startsWith(code)) throw new Error(`SMTP expected ${code}, received: ${response}`);
    return response;
  }

  async command(command: string, code: string): Promise<string> {
    await this.writer.write(utf8(`${command}\r\n`));
    return this.expect(code);
  }

  async sendData(payload: string): Promise<string> {
    await this.writer.write(utf8(`${payload.replace(/\r\n\./g, "\r\n..")}\r\n.\r\n`));
    return this.expect("250");
  }

  async startTls(): Promise<void> {
    await this.command("STARTTLS", "220");
    if (!this.socket.startTls) throw new Error("SMTP socket does not support STARTTLS");
    await this.writer.close();
    await this.reader.cancel();
    this.socket = this.socket.startTls();
    this.reader = this.socket.readable.getReader();
    this.writer = this.socket.writable.getWriter();
    this.buffer = "";
  }

  async close(): Promise<void> {
    try {
      await this.command("QUIT", "221");
    } catch {
      // The server may close immediately after DATA.
    }
    await this.writer.close().catch(() => undefined);
    await this.socket.close().catch(() => undefined);
  }
}

async function sendSmtp(env: Env, config: EmailConfig, message: EmailMessage): Promise<void> {
  void env;
  if (!config.smtpHost || !config.fromEmail) throw new Error("SMTP host and from email are required");
  const { connect } = await import("cloudflare:sockets");
  const secureTransport = config.smtpPort === 465 || config.smtpSecure ? "on" : "starttls";
  const socket = connect(
    { hostname: config.smtpHost, port: config.smtpPort },
    { secureTransport, allowHalfOpen: false },
  ) as unknown as SmtpSocket;
  const client = new SmtpClient(socket);
  const text = message.text ?? htmlToText(message.html);
  const boundary = `cfpress-${crypto.randomUUID()}`;
  const messageBody = [
    `From: ${config.fromName ? `${encodeHeader(config.fromName)} <${config.fromEmail}>` : config.fromEmail}`,
    `To: ${message.to}`,
    `Subject: ${encodeHeader(message.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    toBase64(text).replace(/(.{76})/g, "$1\r\n"),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    toBase64(message.html).replace(/(.{76})/g, "$1\r\n"),
    `--${boundary}--`,
    "",
  ].join("\r\n");

  try {
    await client.expect("220");
    await client.command("EHLO cfpress.local", "250");
    if (secureTransport === "starttls") {
      await client.startTls();
      await client.command("EHLO cfpress.local", "250");
    }
    if (config.smtpUsername) {
      if (config.smtpPassword) {
        await client.command(`AUTH PLAIN ${btoa(`\0${config.smtpUsername}\0${config.smtpPassword}`)}`, "235");
      } else {
        await client.command("AUTH LOGIN", "334");
        await client.command(btoa(config.smtpUsername), "334");
        await client.command(btoa(config.smtpPassword), "235");
      }
    }
    await client.command(`MAIL FROM:<${config.fromEmail}>`, "250");
    await client.command(`RCPT TO:<${message.to}>`, "250");
    await client.command("DATA", "354");
    await client.sendData(messageBody);
  } finally {
    await client.close();
  }
}

async function decryptConfigSecrets(env: Env, config: EmailConfig): Promise<EmailConfig> {
  if (!config.apiKey.startsWith("v1.") && !config.smtpPassword.startsWith("v1.")) return config;
  const { decryptSecret } = await import("../lib/crypto");
  const resolved = { ...config };
  if (config.apiKey.startsWith("v1.")) resolved.apiKey = await decryptSecret(env, config.apiKey);
  if (config.smtpPassword.startsWith("v1.")) resolved.smtpPassword = await decryptSecret(env, config.smtpPassword);
  return resolved;
}

export async function sendEmail(env: Env, message: EmailMessage): Promise<EmailResult> {
  const stored = await getEmailConfig(env);
  const config = await decryptConfigSecrets(env, stored);
  const id = randomId("eml");
  const provider = config.provider;

  try {
    if (config.provider === "none") {
      throw new Error("No email provider is configured. Open Settings → Email Service.");
    }
    if (!config.fromEmail) throw new Error("A sender email address is required");
    if (config.provider === "cloudflare") await sendCloudflare(env, config, message);
    else if (config.provider === "smtp") await sendSmtp(env, config, message);
    else await sendHttp(env, config, message);
    await logDelivery(env, message, provider, "sent");
    return { ok: true, provider, id };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    await logDelivery(env, message, provider, "failed", detail);
    return { ok: false, provider, id, error: detail };
  }
}

function layout(body: string, site: string): string {
  return `<!doctype html>
<html><body style="margin:0;background:#f8fafc;font-family:Inter,Arial,sans-serif;color:#0f172a">
<div style="max-width:560px;margin:0 auto;padding:32px 20px">
  <div style="font-size:18px;font-weight:700;color:#4f46e5;margin-bottom:24px">${APP_NAME} <span style="color:#64748b;font-weight:400">by ${APP_VENDOR}</span></div>
  <div style="background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:28px 24px">${body}</div>
  <p style="font-size:12px;color:#64748b;margin-top:20px">Sent by ${site}. If you did not request this message, you can ignore it.</p>
</div></body></html>`;
}

export async function sendMagicLink(env: Env, to: string, link: string, expiresMinutes = 10): Promise<EmailResult> {
  const site = await siteName(env);
  return sendEmail(env, {
    to,
    kind: "magic-link",
    subject: `Sign in to ${site}`,
    html: layout(
      `<h1 style="font-size:22px;margin:0 0 12px">Your sign-in link</h1>
       <p style="line-height:1.6;color:#334155">This link is valid for ${expiresMinutes} minutes and can be used once.</p>
       <p style="margin:24px 0"><a href="${link}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600">Open ${site}</a></p>
       <p style="font-size:13px;color:#64748b;word-break:break-all">${link}</p>`,
      site,
    ),
  });
}

export async function sendOtp(env: Env, to: string, code: string): Promise<EmailResult> {
  const site = await siteName(env);
  return sendEmail(env, {
    to,
    kind: "otp",
    subject: `${code} is your ${site} sign-in code`,
    html: layout(
      `<h1 style="font-size:22px;margin:0 0 12px">Your sign-in code</h1>
       <div style="font-size:34px;letter-spacing:8px;font-weight:700;color:#0f172a;margin:24px 0">${code}</div>
       <p style="color:#334155">The code expires in 10 minutes and can be used once.</p>`,
      site,
    ),
  });
}

export async function sendEmailChangeCode(
  env: Env,
  to: string,
  input: {
    emailType: "primary" | "recovery";
    side: "previous" | "new";
    previousEmail: string;
    newEmail: string;
    code: string;
    expiresMinutes?: number;
  },
): Promise<EmailResult> {
  const site = await siteName(env);
  const minutes = input.expiresMinutes ?? 10;
  const label = input.emailType === "primary" ? "sign-in email" : "recovery email";
  const title = input.side === "previous" ? "Approve this email change" : "Confirm your new email";
  const action =
    input.side === "previous"
      ? input.previousEmail
        ? `A request was made to change the ${label} on your ${site} account from <strong>${input.previousEmail}</strong> to <strong>${input.newEmail}</strong>.`
        : `A request was made to add <strong>${input.newEmail}</strong> as the ${label} on your ${site} account.`
      : `Use this code to confirm <strong>${input.newEmail}</strong> as the new ${label} on your ${site} account.`;
  return sendEmail(env, {
    to,
    kind: "email-change",
    subject: `${input.code} is your ${site} email confirmation code`,
    html: layout(
      `<h1 style="font-size:22px;margin:0 0 12px">${title}</h1>
       <p style="color:#334155;line-height:1.6">${action}</p>
       <div style="font-size:34px;letter-spacing:8px;font-weight:700;color:#0f172a;margin:24px 0">${input.code}</div>
       <p style="color:#334155">The code expires in ${minutes} minutes and can be used once.</p>
       <p style="font-size:13px;color:#64748b">If you did not request this change, do not share this code. Review your active sessions and recovery settings immediately.</p>`,
      site,
    ),
  });
}

export async function sendTestEmail(env: Env, to: string): Promise<EmailResult> {
  const site = await siteName(env);
  return sendEmail(env, {
    to,
    kind: "test",
    subject: `Test email from ${site}`,
    html: layout(
      `<h1 style="font-size:22px;margin:0 0 12px">Email delivery works</h1>
       <p style="color:#334155;line-height:1.6">This is a test message from ${site}. Your transactional email configuration is ready.</p>`,
      site,
    ),
  });
}

export async function sendSecurityAlert(env: Env, to: string, title: string, detail: string): Promise<EmailResult> {
  const site = await siteName(env);
  return sendEmail(env, {
    to,
    kind: "security",
    subject: `${site}: ${title}`,
    html: layout(`<h1 style="font-size:22px;margin:0 0 12px">${title}</h1><p style="color:#334155;line-height:1.6">${detail}</p>`, site),
  });
}
