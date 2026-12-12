import { describe, expect, it } from "vitest";
import {
  collectTagDependencies,
  formatTag,
  parseTags,
  TagSyntaxError,
} from "../src/shared/tags";

describe("tags grammar", () => {
  it("parses component tags", () => {
    const tags = parseTags("{{component:hero}} text {{component:footer}}");
    expect(tags).toHaveLength(2);
    expect(tags[0]).toEqual(expect.objectContaining({ kind: "component", key: "hero" }));
    expect(tags[1]).toEqual(expect.objectContaining({ kind: "component", key: "footer" }));
  });

  it("parses gallery tags", () => {
    const tags = parseTags("{{gallery:portfolio}}");
    expect(tags[0]).toEqual(expect.objectContaining({ kind: "gallery", key: "portfolio" }));
  });

  it("parses plugin tags", () => {
    const tags = parseTags("{{plugin:testimonials.list}}");
    expect(tags[0]).toEqual(expect.objectContaining({ kind: "plugin", key: "testimonials.list" }));
  });

  it("parses plugin shortcode attributes", () => {
    const tags = parseTags(
      '{{plugin:whatsapp-pro/whatsapp-button label="Chat with us" agent="sales" data-note=\'09:30\'}}',
    );
    expect(tags).toHaveLength(1);
    expect(tags[0]).toEqual(
      expect.objectContaining({
        kind: "plugin",
        key: "whatsapp-pro/whatsapp-button",
        attrs: { label: "Chat with us", agent: "sales", "data-note": "09:30" },
      }),
    );
  });

  it("allows punctuation and colons inside attribute values", () => {
    const tags = parseTags('{{plugin:x/y message="Hi: we reply 09:00–18:00"}}');
    expect(tags[0]?.key).toBe("x/y");
    expect(tags[0]?.attrs?.message).toBe("Hi: we reply 09:00–18:00");
  });

  it("rejects attributes on non-plugin tags", () => {
    expect(() => parseTags('{{component:hero label="Nope"}}')).toThrow(TagSyntaxError);
  });

  it("rejects malformed plugin attributes", () => {
    expect(() => parseTags("{{plugin:x/y label=}}")).toThrow(TagSyntaxError);
    expect(() => parseTags('{{plugin:x/y label="unterminated}}')).toThrow(TagSyntaxError);
  });

  it("parses business tags with safe keys", () => {
    const tags = parseTags("{{business.name}} {{business.tagline}}");
    expect(tags).toHaveLength(2);
    expect(tags[0]).toEqual(expect.objectContaining({ kind: "business", key: "name" }));
    expect(tags[1]).toEqual(expect.objectContaining({ kind: "business", key: "tagline" }));
  });

  it("parses the keyless blog-list tag", () => {
    const tags = parseTags("{{blog-list}}");
    expect(tags).toHaveLength(1);
    expect(tags[0]).toEqual(expect.objectContaining({ kind: "blog-list", key: "" }));
  });

  it("parses blog-post tags with a slug", () => {
    const tags = parseTags("{{blog-post:my-first-post}}");
    expect(tags[0]).toEqual(expect.objectContaining({ kind: "blog-post", key: "my-first-post" }));
  });

  it("still requires a key for blog-post", () => {
    expect(() => parseTags("{{blog-post:}}")).toThrow(TagSyntaxError);
  });

  it("throws on unclosed tag", () => {
    expect(() => parseTags("{{component:hero")).toThrow(TagSyntaxError);
  });

  it("throws on unknown tag type", () => {
    expect(() => parseTags("{{unknown:foo}}")).toThrow(TagSyntaxError);
  });

  it("throws on invalid business field", () => {
    expect(() => parseTags("{{business:}}")).toThrow(TagSyntaxError);
    expect(() => parseTags("{{business:-invalid}}")).toThrow(TagSyntaxError);
  });

  it("collects dependencies grouped by kind", () => {
    const source = "{{component:header}} {{gallery:portfolio}} {{plugin:contact_form}} {{business.name}}";
    const deps = collectTagDependencies(source);
    expect(deps.component).toEqual(["header"]);
    expect(deps.gallery).toEqual(["portfolio"]);
    expect(deps.plugin).toEqual(["contact_form"]);
    expect(deps.business).toEqual(["name"]);
  });

  it("formats tags consistently", () => {
    expect(formatTag("component", "header")).toBe("{{component:header}}");
    expect(formatTag("gallery", "portfolio")).toBe("{{gallery:portfolio}}");
    expect(formatTag("blog-list", "")).toBe("{{blog-list}}");
    expect(formatTag("blog-post", "my-post")).toBe("{{blog-post:my-post}}");
  });
});