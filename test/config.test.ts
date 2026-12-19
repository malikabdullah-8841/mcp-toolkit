import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("uses defaults with nothing set", () => {
    expect(loadConfig({})).toEqual({
      sqlitePath: undefined,
      maxRows: 500,
      fetchAllow: [],
      fetchMaxBytes: 200_000,
      fetchTimeoutMs: 10_000,
      filesRoot: undefined,
      filesMaxBytes: 100_000,
      filesMaxResults: 200,
    });
  });

  it("reads the file tool settings", () => {
    const config = loadConfig({ MCP_FILES_ROOT: " ./docs ", MCP_FILES_MAX_BYTES: "5000", MCP_FILES_MAX_RESULTS: "20" });
    expect(config).toMatchObject({ filesRoot: "./docs", filesMaxBytes: 5000, filesMaxResults: 20 });
    expect(() => loadConfig({ MCP_FILES_MAX_RESULTS: "0" })).toThrow(/MCP_FILES_MAX_RESULTS/);
  });

  it("reads paths, allowlist and limits", () => {
    const config = loadConfig({
      MCP_SQLITE_PATH: " ./data.db ",
      MCP_FETCH_ALLOW: "API.github.com, *.wikipedia.org,,",
      MCP_SQLITE_MAX_ROWS: "50",
      MCP_FETCH_TIMEOUT_MS: "2000",
    });
    expect(config.sqlitePath).toBe("./data.db");
    expect(config.fetchAllow).toEqual(["api.github.com", "*.wikipedia.org"]);
    expect(config.maxRows).toBe(50);
    expect(config.fetchTimeoutMs).toBe(2000);
  });

  it.each(["*", "*.com", "https://example.com", "example.com/path", "exa mple.com"])("rejects allowlist entry %s", (rule) => {
    expect(() => loadConfig({ MCP_FETCH_ALLOW: rule })).toThrow(ConfigError);
  });

  it.each(["0", "abc", "1.5", "20000"])("rejects MCP_SQLITE_MAX_ROWS=%s", (value) => {
    expect(() => loadConfig({ MCP_SQLITE_MAX_ROWS: value })).toThrow(/MCP_SQLITE_MAX_ROWS/);
  });
});
