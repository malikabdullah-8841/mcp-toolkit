import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QueryError, ReadOnlyDatabase } from "../src/tools/sqlite.js";
import { makeSampleDb } from "./helpers.js";

let sample: ReturnType<typeof makeSampleDb>;
let db: ReadOnlyDatabase;

beforeAll(() => {
  sample = makeSampleDb();
  db = new ReadOnlyDatabase(sample.path);
});
afterAll(() => {
  db.close();
  sample.cleanup();
});

describe("ReadOnlyDatabase.query", () => {
  it("returns columns and rows", () => {
    const result = db.query("SELECT id, name FROM customers ORDER BY id");
    expect(result.columns).toEqual(["id", "name"]);
    expect(result.rows).toEqual([
      { id: 1, name: "Ayesha" },
      { id: 2, name: "Ben" },
      { id: 3, name: "Chen" },
    ]);
    expect(result.truncated).toBe(false);
  });

  it("binds ? parameters", () => {
    const result = db.query("SELECT name FROM customers WHERE country = ? OR id = ?", ["GB", 3]);
    expect(result.rows.map((r) => r.name)).toEqual(["Ben", "Chen"]);
  });

  it("supports CTEs and views", () => {
    const result = db.query("WITH t AS (SELECT * FROM order_totals) SELECT COUNT(*) AS n FROM t");
    expect(result.rows).toEqual([{ n: 3 }]);
  });

  it("caps rows and flags truncation", () => {
    const result = db.query("SELECT id FROM orders ORDER BY id", [], 5);
    expect(result.rowCount).toBe(5);
    expect(result.truncated).toBe(true);
  });

  it("does not flag truncation when the row count equals the cap", () => {
    const result = db.query("SELECT id FROM customers", [], 3);
    expect(result.truncated).toBe(false);
  });

  it("keeps large integers exact as strings and returns blobs as base64", () => {
    const result = db.query("SELECT id, big, raw FROM orders WHERE id = 1");
    expect(result.rows[0]).toEqual({ id: 1, big: "9007199254740993", raw: { blob: "aGk=", bytes: 2 } });
  });

  it.each([
    ["INSERT INTO customers (name) VALUES ('x')"],
    ["UPDATE customers SET name = 'x'"],
    ["DELETE FROM customers"],
    ["DROP TABLE customers"],
    ["CREATE TABLE t (x)"],
    ["ATTACH DATABASE ':memory:' AS other"],
    ["PRAGMA query_only = OFF"],
  ])("rejects write statement: %s", (sql) => {
    expect(() => db.query(sql)).toThrow(QueryError);
  });

  it("rejects more than one statement", () => {
    expect(() => db.query("SELECT 1; DELETE FROM customers")).toThrow(QueryError);
    expect(db.query("SELECT COUNT(*) AS n FROM customers").rows).toEqual([{ n: 3 }]);
  });

  it("reports SQL errors as QueryError", () => {
    expect(() => db.query("SELECT nope FROM customers")).toThrow(/no such column/);
    expect(() => db.query("   ")).toThrow(/empty/);
  });

  it("reports a wrong number of parameters as QueryError", () => {
    expect(() => db.query("SELECT * FROM customers WHERE id = ?", [])).toThrow(QueryError);
  });
});

describe("ReadOnlyDatabase.tables", () => {
  it("lists tables and views with columns", () => {
    const tables = db.tables();
    expect(tables.map((t) => `${t.type}:${t.name}`)).toEqual(["table:customers", "view:order_totals", "table:orders"]);
    const customers = tables.find((t) => t.name === "customers")!;
    expect(customers.columns[0]).toEqual({ name: "id", type: "INTEGER", notNull: false, primaryKey: true });
    expect(customers.columns[1]).toMatchObject({ name: "name", notNull: true });
  });
});

it("refuses to create a missing database file", () => {
  expect(() => new ReadOnlyDatabase("/nonexistent/dir/missing.db")).toThrow();
});
