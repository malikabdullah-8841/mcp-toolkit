import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createToolkitServer, type ToolkitServer } from "../src/server.js";
import { fakeFetch, makeSampleDb } from "./helpers.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function connect(toolkit: ToolkitServer): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([toolkit.server.connect(serverSide), client.connect(clientSide)]);
  cleanups.push(() => client.close(), () => toolkit.close());
  return client;
}

function text(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const [first] = result.content as { type: string; text: string }[];
  return first!.text;
}

describe("MCP server", () => {
  it("only registers tools that are configured", async () => {
    const sample = makeSampleDb();
    cleanups.push(sample.cleanup);

    const sqliteOnly = createToolkitServer(loadConfig({ MCP_SQLITE_PATH: sample.path }));
    const fetchOnly = createToolkitServer(loadConfig({ MCP_FETCH_ALLOW: "example.com" }));
    const none = createToolkitServer(loadConfig({}));
    expect(sqliteOnly.tools).toEqual(["sqlite_schema", "sqlite_query"]);
    expect(fetchOnly.tools).toEqual(["http_fetch"]);
    expect(none.tools).toEqual([]);
    await Promise.all([sqliteOnly.close(), fetchOnly.close(), none.close()]);
  });

  it("lists tools with read-only annotations", async () => {
    const sample = makeSampleDb();
    cleanups.push(sample.cleanup);
    const client = await connect(createToolkitServer(loadConfig({ MCP_SQLITE_PATH: sample.path, MCP_FETCH_ALLOW: "example.com" })));

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["http_fetch", "sqlite_query", "sqlite_schema"]);
    for (const tool of tools) expect(tool.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === "http_fetch")!.description).toContain("example.com");
  });

  it("runs SQLite tools end to end", async () => {
    const sample = makeSampleDb();
    cleanups.push(sample.cleanup);
    const client = await connect(createToolkitServer(loadConfig({ MCP_SQLITE_PATH: sample.path, MCP_SQLITE_MAX_ROWS: "2" })));

    const schema = JSON.parse(text(await client.callTool({ name: "sqlite_schema", arguments: {} })));
    expect(schema.tables.map((t: { name: string }) => t.name)).toContain("customers");

    const query = await client.callTool({
      name: "sqlite_query",
      arguments: { sql: "SELECT name FROM customers WHERE id > ? ORDER BY id", params: [0] },
    });
    expect(query.isError).toBeFalsy();
    expect(JSON.parse(text(query))).toMatchObject({ rows: [{ name: "Ayesha" }, { name: "Ben" }], truncated: true });
  });

  it("returns a tool error for writes, leaving the data intact", async () => {
    const sample = makeSampleDb();
    cleanups.push(sample.cleanup);
    const client = await connect(createToolkitServer(loadConfig({ MCP_SQLITE_PATH: sample.path })));

    const result = await client.callTool({ name: "sqlite_query", arguments: { sql: "DELETE FROM customers" } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/read-only/);

    const count = await client.callTool({ name: "sqlite_query", arguments: { sql: "SELECT COUNT(*) AS n FROM customers" } });
    expect(JSON.parse(text(count)).rows).toEqual([{ n: 3 }]);
  });

  it("runs http_fetch end to end and reports blocked hosts as tool errors", async () => {
    const { impl } = fakeFetch({ "https://example.com/": { body: "hi there" } });
    const client = await connect(createToolkitServer(loadConfig({ MCP_FETCH_ALLOW: "example.com" }), { fetchImpl: impl }));

    const ok = await client.callTool({ name: "http_fetch", arguments: { url: "https://example.com/" } });
    expect(ok.isError).toBe(false);
    expect(text(ok)).toMatch(/^HTTP 200 https:\/\/example\.com\/\n/);
    expect(text(ok)).toMatch(/hi there$/);

    const blocked = await client.callTool({ name: "http_fetch", arguments: { url: "https://evil.net/" } });
    expect(blocked.isError).toBe(true);
    expect(text(blocked)).toMatch(/not on the allowlist/);
  });
});
