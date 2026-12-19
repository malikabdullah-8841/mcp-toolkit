# mcp-toolkit

A [Model Context Protocol](https://modelcontextprotocol.io) server that gives AI assistants (Claude Desktop, Claude Code, Cursor and other MCP clients) a small set of **safe, read-only tools**:

| Tool | What it does |
| --- | --- |
| `sqlite_schema` | Lists the tables and views in a SQLite database with their columns |
| `sqlite_query` | Runs one read-only SQL statement with `?` parameters and a row cap |
| `http_fetch` | GETs a URL as text, but only from hosts you allowlist |
| `files_list` | Lists a folder you share, optionally recursively |
| `files_read` | Reads a text file from that folder, whole or by line range |
| `files_search` | Finds lines containing some text across the folder's text files |

Each tool is switched on only when you configure it, so the assistant never sees a tool you did not ask for.

## Quick start

Requires Node.js 22 or newer.

```bash
git clone https://github.com/malikabdullah-8841/mcp-toolkit.git
cd mcp-toolkit
npm install
npm run build
```

Add it to your MCP client. For Claude Desktop, edit `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "toolkit": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-toolkit/dist/index.js"],
      "env": {
        "MCP_SQLITE_PATH": "/absolute/path/to/data.db",
        "MCP_FETCH_ALLOW": "api.github.com,*.wikipedia.org",
        "MCP_FILES_ROOT": "/absolute/path/to/notes"
      }
    }
  }
}
```

For Claude Code:

```bash
claude mcp add toolkit -e MCP_SQLITE_PATH=/absolute/path/to/data.db -e MCP_FETCH_ALLOW=api.github.com -- node /absolute/path/to/mcp-toolkit/dist/index.js
```

Then ask things like *"Which customers spent the most last month?"*, *"Read the GitHub API docs for listing issues."* or *"Where do my notes mention the refund policy?"*

## Configuration

All settings come from environment variables.

| Variable | Default | Meaning |
| --- | --- | --- |
| `MCP_SQLITE_PATH` | unset | SQLite file to expose. Unset means no SQLite tools. |
| `MCP_SQLITE_MAX_ROWS` | `500` | Most rows one query returns (1 to 10000). |
| `MCP_FETCH_ALLOW` | unset | Comma-separated hosts. `example.com` matches only that host; `*.example.com` matches its subdomains. Unset means no fetch tool. |
| `MCP_FETCH_MAX_BYTES` | `200000` | Response bodies are cut off after this many bytes. |
| `MCP_FETCH_TIMEOUT_MS` | `10000` | Timeout for one fetch, redirects included. |
| `MCP_FILES_ROOT` | unset | Folder the file tools may read. Unset means no file tools. |
| `MCP_FILES_MAX_BYTES` | `100000` | Most bytes of text one `files_read` call returns (1000 to 5000000). |
| `MCP_FILES_MAX_RESULTS` | `200` | Most entries one listing and most matches one search returns (1 to 2000). |

The server exits with a clear message if a value is invalid or if no tool is enabled.

## How it works

The server speaks MCP over stdio using the official `@modelcontextprotocol/sdk`. Tool inputs are validated with Zod, and expected failures (a blocked host, a bad query) come back as tool errors the model can read and recover from, not as protocol errors.

**SQLite is read-only at three levels.** The file is opened with `readonly: true`, the connection sets `PRAGMA query_only = ON`, and every statement is compiled first and rejected unless SQLite reports it as read-only. That blocks `INSERT`, `UPDATE`, `DELETE`, DDL, `ATTACH` and writable pragmas, and a second statement after `;` is refused. Rows are streamed and capped, the result says whether it was truncated, integers beyond 2^53 are returned as exact strings, and blobs as base64.

**Fetch only reaches hosts you list.** URLs must be `http` or `https` with no embedded credentials. Redirects are followed by hand (at most 5) and every hop is checked against the allowlist again, so an allowed site cannot redirect the assistant to `169.254.169.254` or your intranet. Bodies are read as a stream and cut off at the size limit, only text, JSON and XML are returned, and the whole request shares one timeout. Over-broad rules such as `*` or `*.com` are refused at startup. The allowlist matches hostnames, not resolved IP addresses, so only list domains whose DNS you trust.

**File access stays inside one folder.** Every path is taken relative to `MCP_FILES_ROOT` and checked twice: as written, so `../` and absolute paths are refused, and again after symlinks are resolved, so a link inside the folder cannot point outside it. Hidden files and folders (`.env`, `.git`, `.ssh` and anything else starting with a dot) are never listed, read or searched. Only text files are returned (anything with a NUL byte counts as binary), reads are capped in bytes and end on a line boundary with a hint where to continue, and files over 10 MB are refused. Search matches plain text, not regular expressions, so a pattern from the model cannot stall the server; it skips `node_modules`, binary files and files over 1 MB, does not follow symlinks while walking, and stops after a capped number of matches. Nothing is ever written.

```
src/
  index.ts         stdio entry point
  server.ts        registers the configured tools on an McpServer
  config.ts        reads and validates environment variables
  tools/sqlite.ts  read-only database wrapper
  tools/fetch.ts   allowlist checks and capped, redirect-aware fetch
  tools/files.ts   folder sandbox: list, read and search
test/              unit tests plus end-to-end tests through a real MCP client
```

## Development

```bash
npm test           # vitest
npm run typecheck  # tsc --noEmit
npm run build      # compile to dist/
```

The tests create throwaway SQLite files and folders (including symlinks that try to escape) and use a fake `fetch`, so they need no network.

## Roadmap

- [x] Read-only SQLite query tool, HTTP fetch tool with a domain allowlist, tests, CI
- [x] Sandboxed file read/search tool
- [ ] Resources and prompts support
- [ ] Rate limiting and an audit log of tool calls
- [ ] Docker image

## License

MIT
