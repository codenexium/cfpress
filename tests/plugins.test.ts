import { describe, expect, it } from "vitest";
import { splitSqlStatements, validatePlugin } from "../src/worker/services/plugins";
import { AppError } from "../src/worker/lib/response";

const BASE_MANIFEST = {
  slug: "testimonials",
  name: "Testimonials",
  version: "1.0.0",
  author: "Test",
  description: "Test plugin",
  schemaSql: "",
};

describe("plugin SQL validation", () => {
  it("splits SQL statements respecting quotes", () => {
    const sql = "CREATE TABLE plg_testimonials_a (id INTEGER, note TEXT DEFAULT 'a;b'); CREATE INDEX plg_testimonials_a_idx ON plg_testimonials_a (id);";
    const statements = splitSqlStatements(sql);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain("DEFAULT 'a;b'");
  });

  it("keeps multi-line statements intact", () => {
    const sql =
      "CREATE TABLE IF NOT EXISTS plg_testimonials_items (\n  id INTEGER PRIMARY KEY,\n  name TEXT NOT NULL\n);\nCREATE INDEX IF NOT EXISTS plg_testimonials_items_idx ON plg_testimonials_items (id);";
    const statements = splitSqlStatements(sql);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain("\n");
    expect(statements[0]).toContain("name TEXT NOT NULL");
  });

  it("accepts valid create table", () => {
    const result = validatePlugin({
      ...BASE_MANIFEST,
      schemaSql:
        "CREATE TABLE IF NOT EXISTS plg_testimonials_items (id INTEGER PRIMARY KEY, name TEXT);",
    });
    expect(result.statements).toHaveLength(1);
    expect(result.tablePrefix).toBe("plg_testimonials_");
  });

  it("accepts valid create index", () => {
    const result = validatePlugin({
      ...BASE_MANIFEST,
      schemaSql:
        "CREATE TABLE IF NOT EXISTS plg_testimonials_items (id INTEGER PRIMARY KEY); CREATE INDEX IF NOT EXISTS plg_testimonials_idx ON plg_testimonials_items (id);",
    });
    expect(result.statements).toHaveLength(2);
  });

  it("rejects DROP statement", () => {
    expect(() =>
      validatePlugin({
        ...BASE_MANIFEST,
        schemaSql: "DROP TABLE plg_testimonials_items;",
      }),
    ).toThrow(AppError);
  });

  it("rejects DELETE statement", () => {
    expect(() =>
      validatePlugin({
        ...BASE_MANIFEST,
        schemaSql: "DELETE FROM plg_testimonials_items;",
      }),
    ).toThrow(AppError);
  });

  it("rejects tables without prefix", () => {
    expect(() =>
      validatePlugin({
        ...BASE_MANIFEST,
        schemaSql: "CREATE TABLE IF NOT EXISTS my_table (id INTEGER);",
      }),
    ).toThrow(AppError);
  });

  it("rejects indexes on non-prefixed tables", () => {
    expect(() =>
      validatePlugin({
        ...BASE_MANIFEST,
        schemaSql:
          "CREATE TABLE IF NOT EXISTS plg_testimonials_items (id INTEGER); CREATE INDEX IF NOT EXISTS my_idx ON my_table (id);",
      }),
    ).toThrow(AppError);
  });

  it("rejects PRAGMA", () => {
    expect(() =>
      validatePlugin({
        ...BASE_MANIFEST,
        schemaSql: "PRAGMA table_info(plg_testimonials_items);",
      }),
    ).toThrow(AppError);
  });

  it("accepts a D1 write field allowlist", () => {
    const result = validatePlugin({
      ...BASE_MANIFEST,
      schemaSql: "CREATE TABLE IF NOT EXISTS plg_testimonials_items (id INTEGER, name TEXT);",
      endpoints: [
        {
          method: "POST",
          path: "/create",
          handler: {
            type: "d1",
            operation: "insert",
            table: "plg_testimonials_items",
            fields: ["name"],
          },
        },
      ],
    });
    const handler = result.manifest.endpoints[0]?.handler;
    expect(handler?.type).toBe("d1");
    if (handler?.type === "d1") expect(handler.fields).toEqual(["name"]);
  });

  it("rejects invalid D1 write field names", () => {
    expect(() =>
      validatePlugin({
        ...BASE_MANIFEST,
        schemaSql: "CREATE TABLE IF NOT EXISTS plg_testimonials_items (id INTEGER, name TEXT);",
        endpoints: [
          {
            method: "POST",
            path: "/create",
            handler: {
              type: "d1",
              operation: "insert",
              table: "plg_testimonials_items",
              fields: ["name; DROP TABLE users"],
            },
          },
        ],
      }),
    ).toThrow(AppError);
  });
});