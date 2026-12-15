import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { Config } from "./config.js";
import { fetchAllowed, FetchError } from "./tools/fetch.js";
import { QueryError, ReadOnlyDatabase } from "./tools/sqlite.js";

export interface ToolkitServer {
  server: McpServer;
  tools: string[];
  close(): Promise<void>;
}

export interface ServerDeps {
  fetchImpl?: typeof fetch;
}

const VERSION = "0.1.0";

export function createToolkitServer(config: Config, deps: ServerDeps = {}): ToolkitServer {
  const server = new McpServer({ name: "mcp-toolkit", version: VERSION });
  const tools: string[] = [];
  let db: ReadOnlyDatabase | undefined;

  if (config.sqlitePath) {
    const database = new ReadOnlyDatabase(config.sqlitePath);
    db = database;

    server.registerTool(
      "sqlite_schema",
      {
        title: "SQLite schema",
        description: "List the tables and views in the SQLite database with their columns. Call this before writing a query.",
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      },
      async () => json({ tables: database.tables() }),
    );

    server.registerTool(
      "sqlite_query",
      {
        title: "SQLite query",
        description:
          `Run one read-only SQL statement (SELECT or WITH) against the SQLite database. ` +
          `Use ? placeholders with params instead of pasting values into the SQL. At most ${config.maxRows} rows are returned.`,
        inputSchema: {
          sql: z.string().min(1).max(20_000).describe("A single SELECT/WITH statement"),
          params: z
            .array(z.union([z.string(), z.number(), z.null()]))
            .max(100)
            .optional()
            .describe("Values for ? placeholders, in order"),
        },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      },
      async ({ sql, params }) => {
        try {
          return json(database.query(sql, params ?? [], config.maxRows));
        } catch (err) {
          if (err instanceof QueryError) return failure(err.message);
          throw err;
        }
      },
    );
    tools.push("sqlite_schema", "sqlite_query");
  }

  if (config.fetchAllow.length > 0) {
    server.registerTool(
      "http_fetch",
      {
        title: "HTTP fetch",
        description:
          `GET a web page or API response as text. Only these hosts are allowed: ${config.fetchAllow.join(", ")}. ` +
          `Redirects are followed only within the allowlist and bodies over ${config.fetchMaxBytes} bytes are cut off.`,
        inputSchema: {
          url: z.string().url().max(4_000).describe("Absolute http(s) URL on an allowed host"),
        },
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      async ({ url }) => {
        try {
          const result = await fetchAllowed(url, {
            allow: config.fetchAllow,
            maxBytes: config.fetchMaxBytes,
            timeoutMs: config.fetchTimeoutMs,
            fetchImpl: deps.fetchImpl,
          });
          const head = `HTTP ${result.status} ${result.url}\ncontent-type: ${result.contentType || "unknown"}\nbytes: ${result.bytes}${result.truncated ? " (truncated)" : ""}`;
          return {
            content: [{ type: "text", text: `${head}\n\n${result.body}` }],
            isError: result.status >= 400,
          };
        } catch (err) {
          if (err instanceof FetchError) return failure(err.message);
          throw err;
        }
      },
    );
    tools.push("http_fetch");
  }

  return {
    server,
    tools,
    async close() {
      await server.close();
      db?.close();
    },
  };
}

function json(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function failure(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}
