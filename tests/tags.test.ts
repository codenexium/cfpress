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

  it("parses business tags with safe keys", () => {
    const tags = parseTags("{{business.name}} {{business.tagline}}");
    expect(tags).toHaveLength(2);
    expect(tags[0]).toEqual(expect.objectContaining({ kind: "business", key: "name" }));
    expect(tags[1]).toEqual(expect.objectContaining({ kind: "business", key: "tagline" }));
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
  });
});