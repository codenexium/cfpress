import { escapeAttribute, escapeHtml } from "./crypto";

const EVENT_ATTRIBUTE = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const JS_URL = /(?:href|src|action|formaction|xlink:href)\s*=\s*(?:"|')?\s*javascript:[^"'\s>]*/gi;
const DANGEROUS_TAGS = /<(?:object|embed|applet|base|meta\s+http-equiv=["']?refresh)[\s\S]*?<\/?(?:object|embed|applet|base|meta)[^>]*>/gi;

export function stripActiveContent(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*\/?>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, "")
    .replace(EVENT_ATTRIBUTE, "")
    .replace(JS_URL, 'href="#"')
    .replace(DANGEROUS_TAGS, "");
}

export function stripScripts(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*\/?>/gi, "")
    .replace(EVENT_ATTRIBUTE, "")
    .replace(JS_URL, 'href="#"');
}

export function sanitizeAiHtml(html: string, allowInlineStyles = true): string {
  let output = stripScripts(html);
  output = output.replace(/<iframe\b[\s\S]*?<\/iframe\s*>/gi, "");
  if (!allowInlineStyles) output = output.replace(/\s+style\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
  return output.trim();
}

export function richTextToPlain(html: string): string {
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

export function absoluteMediaUrl(origin: string, slug: string): string {
  return `${origin.replace(/\/$/, "")}/media/${encodeURIComponent(slug)}.webp`;
}

export function attr(value: string): string {
  return escapeAttribute(value);
}

export function text(value: string): string {
  return escapeHtml(value);
}
