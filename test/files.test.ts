import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FileError, FileSandbox, globToRegExp } from "../src/tools/files.js";

let base: string;
let root: string;

/** Builds a small project folder, plus a secret file next to it that must stay out of reach. */
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "mcp-toolkit-files-"));
  root = join(base, "project");
  const put = (rel: string, data: string | Buffer) => {
    const full = join(root, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, data);
  };

  put("README.md", "# Demo\n\nThe Billing service sends invoices.\n");
  put("notes.txt", "line one\r\nline two\r\nline three\r\n");
  put("empty.txt", "");
  put("docs/guide.md", "Install it.\nThen configure billing.\n");
  put("docs/api/endpoints.md", "GET /invoices lists billing records\n");
  put("src/app.ts", 'export const billing = "on";\n');
  put("logo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
  put(".env", "API_KEY=billing-secret\n");
  put(".git/config", "[core] billing\n");
  put("docs/.drafts/plan.md", "billing draft\n");
  put("node_modules/lib/index.js", "billing inside a dependency\n");
  writeFileSync(join(base, "secret.txt"), "outside the root\n");

  symlinkSync(join(base, "secret.txt"), join(root, "escape.txt"));
  symlinkSync(join(root, ".env"), join(root, "env-link"));
  symlinkSync(join(root, "docs", "guide.md"), join(root, "guide-link.md"));
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

const sandbox = (options = {}) => new FileSandbox(root, options);

describe("FileSandbox setup", () => {
  it("refuses a missing root or a file as root", () => {
    expect(() => new FileSandbox(join(base, "nope"))).toThrow(/does not exist/);
    expect(() => new FileSandbox(join(base, "secret.txt"))).toThrow(/not a folder/);
  });
});

describe("path checks", () => {
  it.each([
    ["../secret.txt", /outside the root/],
    ["docs/../../secret.txt", /outside the root/],
    ["/etc/passwd", /relative to the root/],
    [".env", /Hidden/],
    [".git/config", /Hidden/],
    ["docs/.drafts/plan.md", /Hidden/],
    ["escape.txt", /links to a place outside/],
    ["env-link", /Hidden/],
    ["missing.md", /No such file/],
    ["README.md/child", /No such file/],
    ["bad\0name", /NUL/],
  ])("rejects %s", async (path, message) => {
    await expect(sandbox().read(path)).rejects.toThrow(message);
    await expect(sandbox().read(path)).rejects.toBeInstanceOf(FileError);
  });

  it("follows a symlink that stays inside the root", async () => {
    const result = await sandbox().read("guide-link.md");
    expect(result.path).toBe("guide-link.md");
    expect(result.text).toContain("configure billing");
  });

  it("treats an empty path as the root and normalises ./ and trailing slashes", async () => {
    expect((await sandbox().list("")).path).toBe(".");
    expect((await sandbox().list("./docs/")).path).toBe("docs");
  });
});

describe("list", () => {
  it("lists visible entries sorted by name, with file sizes", async () => {
    const { entries, truncated } = await sandbox().list();
    expect(truncated).toBe(false);
    expect(entries.map((e) => e.path)).toEqual([
      "README.md",
      "docs",
      "empty.txt",
      "env-link",
      "escape.txt",
      "guide-link.md",
      "logo.png",
      "node_modules",
      "notes.txt",
      "src",
    ]);
    expect(entries.find((e) => e.path === "README.md")).toEqual({ path: "README.md", type: "file", size: 44 });
    expect(entries.find((e) => e.path === "docs")).toEqual({ path: "docs", type: "dir" });
    expect(entries.find((e) => e.path === "escape.txt")?.type).toBe("symlink");
  });

  it("lists recursively without going into node_modules or hidden folders", async () => {
    const { entries } = await sandbox().list("docs", { recursive: true });
    expect(entries.map((e) => e.path)).toEqual(["docs/api", "docs/guide.md", "docs/api/endpoints.md"]);

    const all = (await sandbox().list(".", { recursive: true })).entries.map((e) => e.path);
    expect(all).toContain("node_modules");
    expect(all).not.toContain("node_modules/lib");
    expect(all.some((p) => p.includes(".drafts") || p.includes(".git"))).toBe(false);
  });

  it("stops at maxResults and says so", async () => {
    const result = await sandbox({ maxResults: 3 }).list();
    expect(result.entries).toHaveLength(3);
    expect(result.truncated).toBe(true);
  });

  it("refuses to list a file", async () => {
    await expect(sandbox().list("README.md")).rejects.toThrow(/Not a folder/);
  });
});

describe("read", () => {
  it("reads a whole text file and handles CRLF line endings", async () => {
    expect(await sandbox().read("notes.txt")).toEqual({
      path: "notes.txt",
      text: "line one\nline two\nline three",
      startLine: 1,
      endLine: 3,
      totalLines: 3,
      truncated: false,
    });
  });

  it("reads a range of lines", async () => {
    const result = await sandbox().read("notes.txt", { startLine: 2, maxLines: 1 });
    expect(result).toMatchObject({ text: "line two", startLine: 2, endLine: 2, totalLines: 3, truncated: false });
  });

  it("cuts off at maxBytes on a line boundary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-toolkit-big-"));
    try {
      const lines = Array.from({ length: 500 }, (_, i) => `row ${String(i + 1).padStart(3, "0")} ${"x".repeat(40)}`);
      writeFileSync(join(dir, "big.txt"), lines.join("\n"));
      writeFileSync(join(dir, "min.js"), "a".repeat(5_000));
      const box = new FileSandbox(dir, { maxBytes: 1_000 });

      const first = await box.read("big.txt");
      expect(first.truncated).toBe(true);
      expect(Buffer.byteLength(first.text)).toBeLessThanOrEqual(1_000);
      expect(first.text.split("\n")).toEqual(lines.slice(0, first.endLine));

      const next = await box.read("big.txt", { startLine: first.endLine + 1 });
      expect(next.text.startsWith(lines[first.endLine]!)).toBe(true);

      const minified = await box.read("min.js");
      expect(minified).toMatchObject({ startLine: 1, endLine: 1, truncated: true });
      expect(minified.text).toHaveLength(1_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads an empty file", async () => {
    expect(await sandbox().read("empty.txt")).toMatchObject({ text: "", totalLines: 0, endLine: 0, truncated: false });
  });

  it("refuses binary files, folders and lines past the end", async () => {
    await expect(sandbox().read("logo.png")).rejects.toThrow(/binary/);
    await expect(sandbox().read("docs")).rejects.toThrow(/Not a file/);
    await expect(sandbox().read("notes.txt", { startLine: 4 })).rejects.toThrow(/past the end/);
  });
});

describe("search", () => {
  it("finds lines case-insensitively, in path order, skipping hidden, binary and node_modules files", async () => {
    const result = await sandbox().search("billing");
    expect(result.truncated).toBe(false);
    expect(result.matches).toEqual([
      { path: "README.md", line: 3, text: "The Billing service sends invoices." },
      { path: "docs/guide.md", line: 2, text: "Then configure billing." },
      { path: "docs/api/endpoints.md", line: 1, text: "GET /invoices lists billing records" },
      { path: "src/app.ts", line: 1, text: 'export const billing = "on";' },
    ]);
  });

  it("can be case-sensitive, limited to a folder or to file names", async () => {
    expect((await sandbox().search("Billing", { caseSensitive: true })).matches.map((m) => m.path)).toEqual(["README.md"]);
    expect((await sandbox().search("billing", { path: "docs" })).matches.map((m) => m.path)).toEqual([
      "docs/guide.md",
      "docs/api/endpoints.md",
    ]);
    expect((await sandbox().search("billing", { filePattern: "*.TS" })).matches.map((m) => m.path)).toEqual(["src/app.ts"]);
  });

  it("stops at maxResults and says so", async () => {
    const result = await sandbox({ maxResults: 2 }).search("billing");
    expect(result.matches).toHaveLength(2);
    expect(result.truncated).toBe(true);
  });

  it("checks the search folder like any other path", async () => {
    await expect(sandbox().search("x", { path: ".." })).rejects.toThrow(/outside the root/);
    await expect(sandbox().search("x", { path: ".git" })).rejects.toThrow(/Hidden/);
    await expect(sandbox().search("")).rejects.toThrow(/empty/);
  });
});

describe("globToRegExp", () => {
  it("supports * and ? and escapes everything else", () => {
    expect(globToRegExp("*.md").test("README.md")).toBe(true);
    expect(globToRegExp("*.md").test("README.mdx")).toBe(false);
    expect(globToRegExp("file?.txt").test("file1.txt")).toBe(true);
    expect(globToRegExp("a+b(1).txt").test("a+b(1).txt")).toBe(true);
    expect(globToRegExp("a+b(1).txt").test("aab1.txt")).toBe(false);
  });
});
