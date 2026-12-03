import { createGenerator } from "@unocss/core";
import { presetWind4 } from "@unocss/preset-wind4";
import { tokensToCssVariables } from "../services/settings";

const COLOR_TOKENS = [
  "primary",
  "primary-dark",
  "slate",
  "muted",
  "surface",
  "background",
  "border",
  "success",
  "danger",
];

const generatorCache = new Map<string, ReturnType<typeof createGenerator>>();

function cacheKey(tokens: Record<string, string>): string {
  return COLOR_TOKENS.map((key) => `${key}:${tokens[key] ?? ""}`).join("|");
}

async function getGenerator(tokens: Record<string, string>) {
  const key = cacheKey(tokens);
  const cached = generatorCache.get(key);
  if (cached) return cached;
  const colors = Object.fromEntries(COLOR_TOKENS.map((name) => [name, `var(--cf-${name})`]));
  const generator = createGenerator({
    presets: [
      presetWind4({
        preflights: { reset: true },
      }),
    ],
    theme: {
      colors,
      font: {
        sans: "var(--cf-font-sans)",
        display: "var(--cf-font-display)",
      },
      radius: {
        DEFAULT: "var(--cf-radius)",
      },
      container: {
        site: "var(--cf-container)",
      },
    },
    safelist: [
      "cf-container",
      "cf-prose",
      "cf-card",
      "cf-button",
      "cf-grid",
      "cf-gallery",
      "cf-hidden",
    ],
  });
  generatorCache.set(key, generator);
  if (generatorCache.size > 20) {
    const first = generatorCache.keys().next().value;
    if (first) generatorCache.delete(first);
  }
  return generator;
}

export const BASE_PUBLIC_CSS = `
*,*::before,*::after{box-sizing:border-box}
html{line-height:1.5;-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;font-family:var(--cf-font-sans);color:var(--cf-slate);background:var(--cf-background);-webkit-font-smoothing:antialiased}
img,picture,video,canvas,svg{display:block;max-width:100%}
img{height:auto}
a{color:inherit;text-decoration:inherit}
button,input,textarea,select{font:inherit}
h1,h2,h3,h4,h5,h6{font-family:var(--cf-font-display);line-height:1.15;margin:0 0 .5em}
p{margin:0 0 1em}
.cf-container{width:100%;max-width:var(--cf-container);margin-inline:auto;padding-inline:clamp(1rem,4vw,2rem)}
.cf-prose{max-width:72ch;line-height:1.75}
.cf-prose h2{margin-top:1.75em}
.cf-prose h3{margin-top:1.4em}
.cf-prose ul,.cf-prose ol{padding-left:1.4em;margin:1em 0}
.cf-prose img{border-radius:var(--cf-radius);margin:1.5rem 0}
.cf-card{background:var(--cf-surface);border:1px solid var(--cf-border);border-radius:var(--cf-radius);padding:1.5rem}
.cf-button{display:inline-flex;align-items:center;justify-content:center;gap:.5rem;background:var(--cf-primary);color:#fff;border:0;border-radius:calc(var(--cf-radius) * .65);padding:.75rem 1.15rem;font-weight:600;cursor:pointer;text-decoration:none}
.cf-button:hover{background:var(--cf-primary-dark)}
.cf-gallery{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:1rem}
.cf-gallery figure{margin:0;border-radius:var(--cf-radius);overflow:hidden;background:var(--cf-surface);border:1px solid var(--cf-border)}
.cf-gallery figcaption{padding:.75rem 1rem;font-size:.875rem;color:var(--cf-muted)}
.cf-site-header{border-bottom:1px solid var(--cf-border);background:var(--cf-surface)}
.cf-site-footer{border-top:1px solid var(--cf-border);margin-top:4rem;padding-block:2.5rem;color:var(--cf-muted)}
.cf-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.font-sans{font-family:var(--cf-font-sans)}
.font-display{font-family:var(--cf-font-display)}
`;

export async function generatePageCss(
  tokens: Record<string, string>,
  html: string,
  extraCss = "",
): Promise<string> {
  const generator = await getGenerator(tokens);
  // Replace unresolved {{designTokens.X}} / {{appearance.X}} template references
  // (emitted by some AI providers), including malformed/unclosed forms such as
  // {{designTokens.primary]]], with the corresponding CSS variable so UnoCSS
  // arbitrary values such as bg-[...] resolve gracefully instead of throwing
  // "Unknown token".
  const sanitizedHtml = html
    .replace(/\{\{(designTokens|appearance)\.([a-zA-Z0-9_-]+)\}\}/g, "var(--cf-$2)")
    .replace(/\{\{(designTokens|appearance)\.([a-zA-Z0-9_-]+)\]+\s*/g, "var(--cf-$2) ");
  const { css } = await generator.generate(sanitizedHtml);
  return [
    ":root{",
    tokensToCssVariables(tokens),
    "}",
    BASE_PUBLIC_CSS,
    css,
    extraCss,
  ].join("\n");
}
