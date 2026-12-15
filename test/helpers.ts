import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Creates a small SQLite file with sample data and returns its path plus a cleanup function. */
export function makeSampleDb(): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "mcp-toolkit-"));
  const path = join(dir, "sample.db");
  const db = new Database(path);
  db.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, country TEXT);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id), total REAL, big INTEGER, raw BLOB);
    CREATE VIEW order_totals AS SELECT customer_id, SUM(total) AS spent FROM orders GROUP BY customer_id;
  `);
  const addCustomer = db.prepare("INSERT INTO customers (name, country) VALUES (?, ?)");
  addCustomer.run("Ayesha", "PK");
  addCustomer.run("Ben", "GB");
  addCustomer.run("Chen", "SG");
  const addOrder = db.prepare("INSERT INTO orders (customer_id, total, big, raw) VALUES (?, ?, ?, ?)");
  for (let i = 1; i <= 30; i++) addOrder.run((i % 3) + 1, i * 10, null, null);
  db.prepare("UPDATE orders SET big = ?, raw = ? WHERE id = 1").run(9007199254740993n, Buffer.from("hi"));
  db.close();
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

type Route = { status?: number; headers?: Record<string, string>; body?: string | Uint8Array<ArrayBuffer> };

/** A fetch stand-in that answers from a fixed table of URLs and records what was requested. */
export function fakeFetch(routes: Record<string, Route>) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    calls.push(url);
    if (init?.redirect !== "manual") throw new Error("expected redirect: manual");
    const route = routes[url];
    if (!route) throw new TypeError(`fetch failed: no route for ${url}`);
    return new Response(route.body ?? "", {
      status: route.status ?? 200,
      headers: { "content-type": "text/plain", ...route.headers },
    });
  }) as typeof fetch;
  return { impl, calls };
}
