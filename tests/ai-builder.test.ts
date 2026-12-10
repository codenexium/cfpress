import { describe, expect, it } from "vitest";
import { aiBuildOptionsSchema } from "../src/shared/schemas";
import { completePrompt } from "../src/worker/services/ai";
import { DEFAULT_AI_MODEL } from "../src/shared/constants";
import type { Env } from "../src/worker/env";
import {
  deriveBuildSteps,
  normalizeBuildPlan,
  planCounts,
  registryForPlan,
  validateTagDependencies,
} from "../src/worker/services/ai-builder";

const options = aiBuildOptionsSchema.parse({});

function planFrom(raw: Record<string, unknown>) {
  return normalizeBuildPlan(raw, "Build a site", options);
}

describe("AI builder plan normalization", () => {
  it("falls back to a usable home page with header and footer", () => {
    const plan = planFrom({ pages: [] });

    expect(plan.pages).toHaveLength(1);
    expect(plan.pages[0]).toEqual(expect.objectContaining({ path: "/", isHome: true }));
    expect(plan.components.map((component) => component.type)).toEqual(
      expect.arrayContaining(["header", "footer"]),
    );
  });

  it("de-duplicates slugs and keeps only generated images in galleries", () => {
    const plan = planFrom({
      media: [
        { slug: "hero", prompt: "A bright bakery counter", alt: "Bakery counter" },
        { slug: "hero", prompt: "A second image with the same slug", alt: "Duplicate" },
      ],
      galleries: [
        { name: "Pastries", slug: "pastries", images: ["hero", "missing-image"] },
      ],
    });

    expect(plan.media).toHaveLength(1);
    expect(plan.galleries[0]?.mediaSlugs).toEqual(["hero"]);
  });

  it("honours the content toggles", () => {
    const plan = normalizeBuildPlan(
      {
        media: [{ slug: "hero", prompt: "A hero image" }],
        galleries: [{ name: "Work", slug: "work", images: ["hero"] }],
        posts: [{ title: "Hello", slug: "hello" }],
        plugins: [{ name: "Contact form", slug: "contact-form" }],
        pages: [{ title: "Home", slug: "home", path: "/", usesBlogList: true, usesGallery: true }],
      },
      "Build a site",
      aiBuildOptionsSchema.parse({ images: false, blog: false, gallery: false, plugins: false }),
    );

    expect(plan.media).toEqual([]);
    expect(plan.galleries).toEqual([]);
    expect(plan.posts).toEqual([]);
    expect(plan.plugins).toEqual([]);
    expect(plan.pages[0]).toEqual(expect.objectContaining({ usesBlogList: false, usesGallery: false }));
  });

  it("caps the page budget", () => {
    const pages = Array.from({ length: 20 }, (_, index) => ({
      title: `Page ${index}`,
      slug: `page-${index}`,
      path: `/page-${index}`,
    }));
    const plan = normalizeBuildPlan(
      { pages },
      "Build a site",
      aiBuildOptionsSchema.parse({ maxPages: 5 }),
    );

    expect(plan.pages).toHaveLength(5);
  });
});

describe("AI builder execution order", () => {
  it("runs dependencies before pages and publishes last", () => {
    const plan = planFrom({
      site: { name: "Bakery", design: { primary: "#b45309" }, business: { name: "Bakery" } },
      components: [{ name: "Hero", slug: "hero-section", type: "section" }],
      media: [{ slug: "hero-image", prompt: "Fresh bread" }],
      galleries: [{ name: "Bakes", slug: "bakes", images: ["hero-image"] }],
      categories: [{ name: "News", slug: "news" }],
      posts: [{ title: "Opening day", slug: "opening-day", path: "/blog/opening-day" }],
      plugins: [{ name: "Contact form", slug: "contact-form" }],
      pages: [{ title: "Home", slug: "home", path: "/" }],
    });
    const steps = deriveBuildSteps(plan, aiBuildOptionsSchema.parse({ publish: true }));
    const kinds = steps.map((step) => step.kind);

    expect(kinds).toEqual([
      "business",
      "design",
      "category",
      "component",
      "component",
      "component",
      "media",
      "gallery",
      "post",
      "plugin",
      "page",
      "appearance",
      "publish",
    ]);
    expect(kinds.indexOf("page")).toBeGreaterThan(kinds.indexOf("post"));
    expect(kinds.indexOf("publish")).toBe(kinds.length - 1);
  });

  it("omits business, design, and publish steps when turned off", () => {
    const plan = planFrom({});
    const steps = deriveBuildSteps(
      plan,
      aiBuildOptionsSchema.parse({ fillBusiness: false, applyDesign: false, publish: false }),
    );

    expect(steps.map((step) => step.kind)).not.toContain("business");
    expect(steps.map((step) => step.kind)).not.toContain("design");
    expect(steps.map((step) => step.kind)).not.toContain("publish");
  });
});

describe("AI builder tag validation", () => {
  it("accepts tags backed by the plan", () => {
    const plan = planFrom({
      components: [{ name: "Hero", slug: "hero-section", type: "section" }],
      media: [{ slug: "hero-image", prompt: "Fresh bread" }],
      galleries: [{ name: "Bakes", slug: "bakes", images: ["hero-image"] }],
      posts: [{ title: "Opening day", slug: "opening-day" }],
      plugins: [{ name: "Contact form", slug: "contact-form" }],
    });
    const registry = registryForPlan(plan);
    const problems = validateTagDependencies(
      [
        "{{component:hero-section}}",
        "{{media:hero-image}}",
        "{{gallery:bakes}}",
        "{{blog-post:opening-day}}",
        "{{blog-list}}",
        "{{plugin:contact-form/contact}}",
        `{{business.${registry.businessFields[0]}}}`,
      ].join(" "),
      registry,
    );

    expect(problems).toEqual([]);
  });

  it("reports unknown dependencies and malformed tags", () => {
    const plan = planFrom({});
    const registry = registryForPlan(plan);

    expect(validateTagDependencies("{{component:missing}} {{blog-post:missing}}", registry)).toEqual([
      'unknown component "missing"',
      'unknown blog post "missing"',
    ]);

    expect(validateTagDependencies("{{component:hero", registry)).toHaveLength(1);
  });

  it("counts planned artifacts", () => {
    const plan = planFrom({
      media: [{ slug: "one", prompt: "One" }, { slug: "two", prompt: "Two" }],
      pages: [{ title: "Home", slug: "home", path: "/" }, { title: "About", slug: "about", path: "/about" }],
    });

    expect(planCounts(plan)).toEqual(
      expect.objectContaining({ pages: 2, images: 2, components: plan.components.length }),
    );
  });
});


describe("Generic AI completion", () => {
  function fakeEnv(response: string) {
    const writes: Array<{ sql: string; bindings: unknown[] }> = [];
    const db = {
      prepare(sql: string) {
        const record = { sql, bindings: [] as unknown[] };
        return {
          bind(...bindings: unknown[]) {
            record.bindings = bindings;
            return this;
          },
          async first<T>() {
            if (/SELECT value FROM settings/.test(sql)) {
              return {
                value: JSON.stringify({
                  provider: "workers-ai",
                  model: DEFAULT_AI_MODEL,
                  apiKey: "",
                  baseUrl: "",
                  systemPrompt: "Site system prompt",
                }),
              } as T;
            }
            return null;
          },
          async run() {
            writes.push(record);
            return { success: true, meta: {} };
          },
          async all() {
            return { results: [] };
          },
        };
      },
    } as unknown as D1Database;
    const env = {
      DB: db,
      AI: {
        async run() {
          return { response };
        },
      },
    } as unknown as Env;
    return { env, writes };
  }

  it("parses JSON from fenced model output and records the generation", async () => {
    const { env, writes } = fakeEnv('```json\n{"name":"Contact","fields":[{"name":"email"}]}\n```');
    const result = await completePrompt(env, {
      prompt: "Build a contact form",
      mode: "json",
      maxTokens: 500,
    });

    expect(result.json).toEqual({ name: "Contact", fields: [{ name: "email" }] });
    expect(result.text).toContain("Contact");
    const insert = writes.find((write) => write.sql.includes("ai_generations"));
    expect(insert).toBeTruthy();
    expect(insert!.sql).toContain("'succeeded'");
    expect(insert!.bindings).toContain("completion-json");
  });

  it("returns plain text without attempting JSON parsing", async () => {
    const { env } = fakeEnv("A short tagline");
    const result = await completePrompt(env, { prompt: "Write a tagline", mode: "text" });

    expect(result.text).toBe("A short tagline");
    expect(result.json).toBeNull();
  });

  it("rejects malformed JSON and records the failure", async () => {
    const { env, writes } = fakeEnv("not json at all");
    await expect(completePrompt(env, { prompt: "Return JSON", mode: "json" })).rejects.toThrow(/valid JSON/);

    const insert = writes.find((write) => write.sql.includes("ai_generations"));
    expect(insert).toBeTruthy();
    expect(insert!.sql).toContain("'failed'");
  });
});
