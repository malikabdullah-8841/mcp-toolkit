import { normalizeAllowlist } from "./tools/fetch.js";

export interface Config {
  /** Path to a SQLite file; the SQLite tools are only registered when set. */
  sqlitePath?: string;
  maxRows: number;
  /** Hosts the fetch tool may reach; the tool is only registered when non-empty. */
  fetchAllow: string[];
  fetchMaxBytes: number;
  fetchTimeoutMs: number;
  /** Folder the file tools may read; they are only registered when set. */
  filesRoot?: string;
  filesMaxBytes: number;
  filesMaxResults: number;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const sqlitePath = env.MCP_SQLITE_PATH?.trim() || undefined;
  const filesRoot = env.MCP_FILES_ROOT?.trim() || undefined;
  const fetchAllow = normalizeAllowlist((env.MCP_FETCH_ALLOW ?? "").split(","));

  for (const rule of fetchAllow) {
    if (!/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(rule) && !/^\[[0-9a-f:]+\]$/.test(rule)) {
      throw new ConfigError(`MCP_FETCH_ALLOW: "${rule}" is not a hostname or *.domain pattern`);
    }
    if (rule === "*" || /^\*\.[^.]+$/.test(rule)) {
      throw new ConfigError(`MCP_FETCH_ALLOW: "${rule}" is too broad; list domains explicitly`);
    }
  }

  return {
    sqlitePath,
    maxRows: intFrom(env, "MCP_SQLITE_MAX_ROWS", 500, 1, 10_000),
    fetchAllow,
    fetchMaxBytes: intFrom(env, "MCP_FETCH_MAX_BYTES", 200_000, 1_000, 5_000_000),
    fetchTimeoutMs: intFrom(env, "MCP_FETCH_TIMEOUT_MS", 10_000, 100, 60_000),
    filesRoot,
    filesMaxBytes: intFrom(env, "MCP_FILES_MAX_BYTES", 100_000, 1_000, 5_000_000),
    filesMaxResults: intFrom(env, "MCP_FILES_MAX_RESULTS", 200, 1, 2_000),
  };
}

function intFrom(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ConfigError(`${key} must be a whole number between ${min} and ${max}, got "${raw}"`);
  }
  return n;
}
