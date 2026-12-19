#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { createToolkitServer } from "./server.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const toolkit = createToolkitServer(config);
  if (toolkit.tools.length === 0) {
    console.error("mcp-toolkit: no tools enabled. Set MCP_SQLITE_PATH, MCP_FETCH_ALLOW and/or MCP_FILES_ROOT.");
    process.exit(1);
  }

  const shutdown = () => {
    void toolkit.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await toolkit.server.connect(new StdioServerTransport());
  // stdout carries the protocol, so diagnostics go to stderr.
  console.error(`mcp-toolkit ready: ${toolkit.tools.join(", ")}`);
}

main().catch((err: unknown) => {
  console.error(`mcp-toolkit: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
