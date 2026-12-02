import { describe, expect, it } from "vitest";
import { validateArchive, BACKUP_FORMAT, BACKUP_VERSION } from "../src/worker/services/backup";
import { AppError } from "../src/worker/lib/response";

describe("backup validation", () => {
  const minimal = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    app: { name: "CFPress", version: "0.1.0" },
    site: { name: "Test", url: "https://example.com" },
    data: { pages: [], blog_posts: [], components: [] },
    pluginSchema: {},
    pluginData: {},
    mediaFiles: [],
  };

  it("accepts a valid backup archive", () => {
    const validated = validateArchive(minimal);
    expect(validated.format).toBe(BACKUP_FORMAT);
    expect(validated.version).toBe(BACKUP_VERSION);
    expect(validated.data.pages).toEqual([]);
  });

  it("rejects wrong format", () => {
    expect(() => validateArchive({ ...minimal, format: "other" })).toThrow(AppError);
  });

  it("rejects unsupported version", () => {
    expect(() => validateArchive({ ...minimal, version: BACKUP_VERSION + 1 })).toThrow(AppError);
  });

  it("rejects missing data", () => {
    expect(() => validateArchive({ ...minimal, data: undefined })).toThrow(AppError);
  });

  it("rejects array input", () => {
    expect(() => validateArchive([])).toThrow(AppError);
  });

  it("defaults missing app/site/createdAt", () => {
    const validated = validateArchive({
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      data: { pages: [] },
    });
    expect(validated.app).toEqual({ name: "CFPress", version: "0.1.0" });
    expect(validated.site).toEqual({ name: "CFPress", url: "" });
  });
});