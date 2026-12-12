import { describe, expect, it } from "vitest";
import { splitSqlStatements, validatePlugin } from "../src/worker/services/plugins";
import { runD1 } from "../src/worker/routes/plugins";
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

  it("accepts D1 paging/search/sort allowlists and conditional notifications", () => {
    const result = validatePlugin({
      ...BASE_MANIFEST,
      schemaSql: "CREATE TABLE IF NOT EXISTS plg_testimonials_items (id INTEGER, name TEXT, status TEXT DEFAULT 'new');",
      endpoints: [
        {
          method: "GET",
          path: "/items",
          handler: {
            type: "d1",
            operation: "select",
            table: "plg_testimonials_items",
            columns: ["id", "name", "status"],
            searchColumns: ["name", "status"],
            sortableColumns: ["name", "status"],
            limit: 100,
            orderBy: "id DESC",
          },
        },
        {
          method: "POST",
          path: "/notify/owner",
          handler: {
            type: "email",
            to: "{{settings.ownerEmail}}",
            subject: "New item",
            html: "<p>{{name}}</p>",
            replyTo: "{{email}}",
            enabledWhen: "settings.notifyOwner",
          },
        },
        {
          method: "POST",
          path: "/notify/webhook",
          handler: {
            type: "webhook",
            url: "{{settings.webhookUrl}}",
            body: {},
            enabledWhen: "settings.notifyWebhook",
          },
        },
      ],
    });

    const select = result.manifest.endpoints[0]?.handler;
    expect(select?.type).toBe("d1");
    if (select?.type === "d1") {
      expect(select.searchColumns).toEqual(["name", "status"]);
      expect(select.sortableColumns).toEqual(["name", "status"]);
    }
    const webhook = result.manifest.endpoints[2]?.handler;
    expect(webhook?.type).toBe("webhook");
    if (webhook?.type === "webhook") {
      expect(webhook.enabledWhen).toBe("settings.notifyWebhook");
      expect(webhook.url).toBe("{{settings.webhookUrl}}");
    }
    const email = result.manifest.endpoints[1]?.handler;
    expect(email?.type).toBe("email");
    if (email?.type === "email") {
      expect(email.replyTo).toBe("{{email}}");
      expect(email.enabledWhen).toBe("settings.notifyOwner");
    }
  });

  it("rejects invalid D1 search or sort column names", () => {
    expect(() =>
      validatePlugin({
        ...BASE_MANIFEST,
        schemaSql: "CREATE TABLE IF NOT EXISTS plg_testimonials_items (id INTEGER, name TEXT);",
        endpoints: [
          {
            method: "GET",
            path: "/items",
            handler: {
              type: "d1",
              operation: "select",
              table: "plg_testimonials_items",
              searchColumns: ["name; DROP TABLE users"],
            },
          },
        ],
      }),
    ).toThrow(AppError);
  });

  it("accepts a D1 bulk insert with system columns for an admin endpoint", () => {
    const result = validatePlugin({
      ...BASE_MANIFEST,
      schemaSql: "CREATE TABLE IF NOT EXISTS plg_testimonials_items (id TEXT PRIMARY KEY, name TEXT, created_at INTEGER);",
      endpoints: [
        {
          method: "POST",
          path: "/import",
          auth: "admin",
          handler: {
            type: "d1",
            operation: "insertMany",
            table: "plg_testimonials_items",
            fields: ["id", "name", "created_at"],
            maxRows: 200,
            ignoreConflicts: true,
            allowSystemColumns: true,
          },
        },
      ],
    });
    const handler = result.manifest.endpoints[0]?.handler;
    expect(handler?.type).toBe("d1");
    if (handler?.type === "d1") {
      expect(handler.operation).toBe("insertMany");
      expect(handler.allowSystemColumns).toBe(true);
      expect(handler.ignoreConflicts).toBe(true);
      expect(handler.maxRows).toBe(200);
    }
  });

  it("rejects system columns on a public D1 endpoint", () => {
    expect(() =>
      validatePlugin({
        ...BASE_MANIFEST,
        schemaSql: "CREATE TABLE IF NOT EXISTS plg_testimonials_items (id TEXT, name TEXT);",
        endpoints: [
          {
            method: "POST",
            path: "/import",
            auth: "public",
            handler: {
              type: "d1",
              operation: "insertMany",
              table: "plg_testimonials_items",
              fields: ["id", "name"],
              allowSystemColumns: true,
            },
          },
        ],
      }),
    ).toThrow(/allowSystemColumns/);
  });

  it("accepts an ai endpoint handler with JSON mode defaults", () => {
    const result = validatePlugin({
      ...BASE_MANIFEST,
      endpoints: [
        {
          method: "POST",
          path: "/draft",
          auth: "admin",
          handler: {
            type: "ai",
            prompt: "Write a thank-you note for {{name}}",
            system: "You are a copywriter.",
          },
        },
      ],
    });
    const handler = result.manifest.endpoints[0]?.handler;
    expect(handler?.type).toBe("ai");
    if (handler?.type === "ai") {
      expect(handler.mode).toBe("json");
      expect(handler.maxTokens).toBe(2048);
      expect(handler.temperature).toBe(0.2);
      expect(handler.prompt).toContain("{{name}}");
    }
  });

  it("rejects an ai endpoint handler with an empty prompt", () => {
    expect(() =>
      validatePlugin({
        ...BASE_MANIFEST,
        endpoints: [
          {
            method: "POST",
            path: "/draft",
            handler: { type: "ai", prompt: "" },
          },
        ],
      }),
    ).toThrow(/prompt/);
  });

  it("rejects a public ai endpoint handler", () => {
    expect(() =>
      validatePlugin({
        ...BASE_MANIFEST,
        endpoints: [
          {
            method: "POST",
            path: "/draft",
            auth: "public",
            handler: { type: "ai", prompt: "Write a summary" },
          },
        ],
      }),
    ).toThrow(/auth/);
  });
});

describe("plugin D1 bulk inserts", () => {
  class FakeStatement {
    sql: string;
    values: unknown[] = [];
    constructor(sql: string) {
      this.sql = sql;
    }
    bind(...values: unknown[]) {
      this.values = values;
      return this;
    }
    async all() {
      return { results: [] };
    }
    async first() {
      return { count: 0 };
    }
  }

  class FakeDb {
    statements: FakeStatement[] = [];
    lastStatement: FakeStatement | null = null;
    prepare(sql: string) {
      const statement = new FakeStatement(sql);
      this.lastStatement = statement;
      return statement;
    }
    async batch(statements: FakeStatement[]) {
      this.statements.push(...statements);
      return statements.map(() => ({ meta: { changes: 1 } }));
    }
  }

  const handler = {
    type: "d1" as const,
    operation: "insertMany" as const,
    table: "plg_testimonials_items",
    columns: [],
    where: {},
    values: {},
    fields: ["id", "name", "created_at"],
    limit: 1,
    orderBy: "",
    searchColumns: [],
    sortableColumns: [],
    maxRows: 2,
    ignoreConflicts: true,
    allowSystemColumns: true,
  };

  const context = (db: FakeDb, signedIn: boolean) =>
    ({
      env: { DB: db },
      get: (key: string) => (key === "user" && signedIn ? { id: "user_1" } : null),
    }) as never;

  it("preserves ids and timestamps for an admin import", async () => {
    const db = new FakeDb();
    const result = await runD1(context(db, true), "testimonials", handler, {
      rows: [
        { id: "row_1", name: "First", created_at: 1700000000000, ignored: "nope" },
        { id: "row_2", name: "Second", created_at: 1700000001000 },
      ],
    });
    expect(result).toEqual({ inserted: 2, skipped: 0, rows: 2 });
    expect(db.statements).toHaveLength(2);
    expect(db.statements[0]?.sql).toBe(
      "INSERT OR IGNORE INTO plg_testimonials_items (id, name, created_at) VALUES (?, ?, ?)",
    );
    expect(db.statements[0]?.values).toEqual(["row_1", "First", 1700000000000]);
    expect(db.statements[1]?.values).toEqual(["row_2", "Second", 1700000001000]);
  });

  it("drops system columns when the caller is not signed in", async () => {
    const db = new FakeDb();
    await runD1(context(db, false), "testimonials", handler, {
      rows: [{ id: "row_1", name: "First", created_at: 1700000000000 }],
    });
    expect(db.statements[0]?.sql).toBe(
      "INSERT OR IGNORE INTO plg_testimonials_items (name) VALUES (?)",
    );
    expect(db.statements[0]?.values).toEqual(["First"]);
  });

  it("rejects rows that only contain system columns for anonymous callers", async () => {
    const db = new FakeDb();
    await expect(
      runD1(context(db, false), "testimonials", handler, {
        rows: [{ id: "row_1", created_at: 1700000000000 }],
      }),
    ).rejects.toThrow(/No values supplied/);
  });

  it("caps the number of rows per request", async () => {
    const db = new FakeDb();
    await expect(
      runD1(context(db, true), "testimonials", handler, {
        rows: [{ name: "a" }, { name: "b" }, { name: "c" }],
      }),
    ).rejects.toThrow(/At most 2 rows/);
  });
});

describe("plugin D1 retention pruning", () => {
  class FakeStatement {
    sql: string;
    values: unknown[] = [];
    constructor(sql: string) {
      this.sql = sql;
    }
    bind(...values: unknown[]) {
      this.values = values;
      return this;
    }
    async run() {
      return { meta: { last_row_id: 1, changes: 1 } };
    }
  }

  class FakeDb {
    statements: FakeStatement[] = [];
    prepare(sql: string) {
      const statement = new FakeStatement(sql);
      this.statements.push(statement);
      return statement;
    }
  }

  const handler = {
    type: "d1" as const,
    operation: "insert" as const,
    table: "plg_testimonials_events",
    columns: [],
    where: {},
    values: {},
    fields: ["event_date"],
    limit: 1,
    orderBy: "",
    searchColumns: [],
    sortableColumns: [],
    maxRows: 100,
    ignoreConflicts: false,
    allowSystemColumns: false,
    pruneAfterDays: 90,
    pruneColumn: "created_at",
  };

  const context = (db: FakeDb) => ({ env: { DB: db }, get: () => null }) as never;

  it("deletes rows older than the retention window after an insert", async () => {
    const db = new FakeDb();
    const result = await runD1(context(db), "testimonials", handler, { event_date: "2026-01-01" });
    expect(result).toEqual({ inserted: true, id: 1 });
    expect(db.statements).toHaveLength(2);
    expect(db.statements[0]?.sql).toContain("INSERT INTO plg_testimonials_events");
    expect(db.statements[1]?.sql).toBe("DELETE FROM plg_testimonials_events WHERE created_at < ?");
    expect(typeof db.statements[1]?.values[0]).toBe("number");
  });

  it("skips pruning when no retention window is configured", async () => {
    const db = new FakeDb();
    await runD1(
      context(db),
      "testimonials",
      { ...handler, pruneAfterDays: 0, pruneColumn: "" },
      { event_date: "2026-01-01" },
    );
    expect(db.statements).toHaveLength(1);
  });
});

describe("plugin D1 select filtering", () => {
  class FakeStatement {
    sql: string;
    values: unknown[] = [];
    constructor(sql: string) {
      this.sql = sql;
    }
    bind(...values: unknown[]) {
      this.values = values;
      return this;
    }
    async all() {
      return { results: [] };
    }
    async first() {
      return { count: 0 };
    }
  }

  class FakeDb {
    lastStatement: FakeStatement | null = null;
    prepare(sql: string) {
      const statement = new FakeStatement(sql);
      this.lastStatement = statement;
      return statement;
    }
  }

  const handler = {
    type: "d1" as const,
    operation: "select" as const,
    table: "plg_testimonials_items",
    columns: ["id", "name"],
    where: { form_id: "?:form" },
    values: {},
    fields: [],
    limit: 500,
    orderBy: "",
    searchColumns: [],
    sortableColumns: [],
    maxRows: 100,
    ignoreConflicts: false,
    allowSystemColumns: false,
  };

  const context = (db: FakeDb) => ({ env: { DB: db }, get: () => null }) as never;

  it("omits an optional where clause when the value is absent", async () => {
    const db = new FakeDb();
    await runD1(context(db), "testimonials", handler, {});
    expect(db.lastStatement?.sql).toBe(
      "SELECT id, name FROM plg_testimonials_items LIMIT ? OFFSET ?",
    );
    expect(db.lastStatement?.values).toEqual([500, 0]);
  });

  it("binds an optional where clause when the value is present", async () => {
    const db = new FakeDb();
    await runD1(context(db), "testimonials", handler, { form: "contact" });
    expect(db.lastStatement?.sql).toBe(
      "SELECT id, name FROM plg_testimonials_items WHERE form_id = ? LIMIT ? OFFSET ?",
    );
    expect(db.lastStatement?.values).toEqual(["contact", 500, 0]);
  });
});