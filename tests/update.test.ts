import { describe, expect, it } from "vitest";
import { compareVersions, updateType } from "../src/worker/services/update";

describe("update version comparison", () => {
  it("compares equal versions", () => {
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("v2.1.3", "2.1.3")).toBe(0);
  });

  it("detects newer versions", () => {
    expect(compareVersions("1.1.0", "1.0.0")).toBe(1);
    expect(compareVersions("2.0.0", "1.9.9")).toBe(1);
    expect(compareVersions("1.0.10", "1.0.9")).toBe(1);
  });

  it("detects older versions", () => {
    expect(compareVersions("1.0.0", "1.1.0")).toBe(-1);
    expect(compareVersions("0.9.0", "1.0.0")).toBe(-1);
  });

  it("classifies major updates", () => {
    expect(updateType("1.0.0", "2.0.0")).toBe("major");
  });

  it("classifies minor updates", () => {
    expect(updateType("1.0.0", "1.1.0")).toBe("minor");
  });

  it("classifies patch updates", () => {
    expect(updateType("1.0.0", "1.0.1")).toBe("patch");
  });

  it("returns none for same or older", () => {
    expect(updateType("1.0.0", "1.0.0")).toBe("none");
    expect(updateType("2.0.0", "1.9.9")).toBe("none");
  });

  it("handles prerelease ordering", () => {
    expect(compareVersions("1.0.0-alpha", "1.0.0")).toBe(-1);
    expect(compareVersions("1.0.0", "1.0.0-alpha")).toBe(1);
    expect(compareVersions("1.0.0-beta", "1.0.0-alpha")).toBe(1);
  });

  it("handles missing version segments", () => {
    expect(compareVersions("1", "1.0.0")).toBe(0);
    expect(compareVersions("2", "1.9.9")).toBe(1);
  });
});