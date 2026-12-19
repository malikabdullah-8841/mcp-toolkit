import { realpathSync, statSync } from "node:fs";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";

export interface SandboxOptions {
  /** Most bytes of file text one read returns. */
  maxBytes?: number;
  /** Most entries one listing returns and most matches one search returns. */
  maxResults?: number;
}

export type EntryType = "file" | "dir" | "symlink" | "other";

export interface Entry {
  path: string;
  type: EntryType;
  size?: number;
}

export interface ListResult {
  path: string;
  entries: Entry[];
  truncated: boolean;
}

export interface ReadOptions {
  /** First line to return, counted from 1. */
  startLine?: number;
  /** Most lines to return. */
  maxLines?: number;
}

export interface ReadResult {
  path: string;
  text: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
}

export interface SearchOptions {
  /** Folder to search, relative to the root. */
  path?: string;
  /** Only search files whose name matches this pattern, e.g. `*.md`. */
  filePattern?: string;
  caseSensitive?: boolean;
}

export interface SearchMatch {
  path: string;
  line: number;
  text: string;
}

export interface SearchResult {
  matches: SearchMatch[];
  filesSearched: number;
  truncated: boolean;
}

export class FileError extends Error {
  override name = "FileError";
}

/** Files larger than this are refused by read (a line range still has to load the file). */
export const MAX_READ_FILE_BYTES = 10_000_000;
/** Files larger than this are skipped by search. */
export const MAX_SEARCH_FILE_BYTES = 1_000_000;
/** A search stops after looking at this many files. */
export const MAX_SEARCH_FILES = 10_000;
/** Recursive listings and searches do not go into these folders. */
const SKIPPED_DIRS = new Set(["node_modules"]);
const MAX_LINE_CHARS = 300;
const MAX_LIST_DEPTH = 8;

/**
 * Read-only access to one folder. Every path is resolved relative to the root
 * and checked twice: once as written (so `..` cannot climb out) and once after
 * symlinks are followed (so a link cannot point out). Hidden files and folders
 * such as `.env`, `.git` or `.ssh` are never listed, read or searched.
 */
export class FileSandbox {
  readonly root: string;
  private readonly maxBytes: number;
  private readonly maxResults: number;

  constructor(root: string, options: SandboxOptions = {}) {
    let real: string;
    try {
      real = realpathSync.native(root);
    } catch {
      throw new FileError(`Root folder does not exist: ${root}`);
    }
    if (!statSync(real).isDirectory()) throw new FileError(`Root is not a folder: ${root}`);
    this.root = real;
    this.maxBytes = options.maxBytes ?? 100_000;
    this.maxResults = options.maxResults ?? 200;
  }

  async list(rel = ".", options: { recursive?: boolean } = {}): Promise<ListResult> {
    const dir = await this.resolve(rel);
    if (!(await stat(dir.abs)).isDirectory()) throw new FileError(`Not a folder: ${dir.rel}`);

    const entries: Entry[] = [];
    let truncated = false;
    const queue: { abs: string; rel: string; depth: number }[] = [{ abs: dir.abs, rel: dir.rel, depth: 0 }];

    outer: while (queue.length > 0) {
      const current = queue.shift()!;
      for (const child of await this.children(current.abs, current.rel)) {
        if (entries.length >= this.maxResults) {
          truncated = true;
          break outer;
        }
        const entry: Entry = { path: child.rel, type: child.type };
        if (child.type === "file") entry.size = (await lstat(child.abs)).size;
        entries.push(entry);
        const descend = options.recursive && child.type === "dir" && !SKIPPED_DIRS.has(child.name);
        if (descend && current.depth + 1 < MAX_LIST_DEPTH) {
          queue.push({ abs: child.abs, rel: child.rel, depth: current.depth + 1 });
        }
      }
    }
    return { path: dir.rel, entries, truncated };
  }

  async read(rel: string, options: ReadOptions = {}): Promise<ReadResult> {
    const file = await this.resolve(rel);
    const info = await stat(file.abs);
    if (!info.isFile()) throw new FileError(`Not a file: ${file.rel}`);
    if (info.size > MAX_READ_FILE_BYTES) {
      throw new FileError(`${file.rel} is ${info.size} bytes; files over ${MAX_READ_FILE_BYTES} bytes are not read`);
    }

    const buffer = await readFile(file.abs);
    if (looksBinary(buffer)) throw new FileError(`${file.rel} looks like a binary file; only text files are read`);

    const lines = splitLines(buffer.toString("utf8"));
    const startLine = options.startLine ?? 1;
    if (startLine > Math.max(lines.length, 1)) {
      throw new FileError(`${file.rel} has ${lines.length} lines; startLine ${startLine} is past the end`);
    }

    const wanted = lines.slice(startLine - 1, options.maxLines ? startLine - 1 + options.maxLines : undefined);
    const kept: string[] = [];
    let bytes = 0;
    let clipped = false;
    for (const line of wanted) {
      const size = Buffer.byteLength(line, "utf8") + 1;
      if (bytes + size > this.maxBytes) {
        // A single line longer than the cap (minified code, say) is cut rather than returned whole.
        if (kept.length === 0) {
          kept.push(Buffer.from(line, "utf8").subarray(0, this.maxBytes).toString("utf8"));
          clipped = true;
        }
        break;
      }
      kept.push(line);
      bytes += size;
    }
    return {
      path: file.rel,
      text: kept.join("\n"),
      startLine,
      endLine: startLine + kept.length - 1,
      totalLines: lines.length,
      truncated: clipped || kept.length < wanted.length,
    };
  }

  async search(query: string, options: SearchOptions = {}): Promise<SearchResult> {
    if (query === "") throw new FileError("Search text must not be empty");
    const dir = await this.resolve(options.path ?? ".");
    if (!(await stat(dir.abs)).isDirectory()) throw new FileError(`Not a folder: ${dir.rel}`);

    const nameFilter = options.filePattern ? globToRegExp(options.filePattern) : undefined;
    const needle = options.caseSensitive ? query : query.toLowerCase();
    const matches: SearchMatch[] = [];
    let filesSearched = 0;

    // Depth-first with an explicit stack; children are pushed in reverse so files come out in sorted order.
    const stack: { abs: string; rel: string }[] = [dir];
    while (stack.length > 0) {
      const current = stack.pop()!;
      const children = await this.children(current.abs, current.rel);
      const subdirs = children.filter((c) => c.type === "dir" && !SKIPPED_DIRS.has(c.name));
      stack.push(...subdirs.reverse());
      for (const child of children) {
        if (child.type !== "file" || (nameFilter && !nameFilter.test(child.name))) continue;
        if (filesSearched >= MAX_SEARCH_FILES) return { matches, filesSearched, truncated: true };
        if ((await lstat(child.abs)).size > MAX_SEARCH_FILE_BYTES) continue;

        const buffer = await readFile(child.abs);
        if (looksBinary(buffer)) continue;
        filesSearched++;

        const lines = splitLines(buffer.toString("utf8"));
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i]!;
          const haystack = options.caseSensitive ? line : line.toLowerCase();
          if (!haystack.includes(needle)) continue;
          if (matches.length >= this.maxResults) return { matches, filesSearched, truncated: true };
          matches.push({ path: child.rel, line: i + 1, text: clip(line.trim()) });
        }
      }
    }
    return { matches, filesSearched, truncated: false };
  }

  /**
   * Turns a path from the model into an absolute path inside the root, or
   * throws. `rel` in the result is the path as the model should see it.
   */
  async resolve(raw: string): Promise<{ abs: string; rel: string }> {
    const input = raw.trim() === "" ? "." : raw.trim();
    if (input.includes("\0")) throw new FileError("Paths must not contain NUL characters");
    if (path.isAbsolute(input)) throw new FileError(`Use a path relative to the root folder, not ${input}`);

    const abs = path.resolve(this.root, input);
    if (!this.contains(abs)) throw new FileError(`${input} is outside the root folder`);
    this.checkVisible(abs, input);

    let real: string;
    try {
      real = await realpath(abs);
    } catch (err) {
      if (isNotFound(err)) throw new FileError(`No such file or folder: ${input}`);
      throw err;
    }
    if (!this.contains(real)) throw new FileError(`${input} links to a place outside the root folder`);
    this.checkVisible(real, input);
    return { abs: real, rel: toPosix(path.relative(this.root, abs)) || "." };
  }

  private contains(abs: string): boolean {
    return abs === this.root || abs.startsWith(this.root + path.sep);
  }

  private checkVisible(abs: string, input: string): void {
    const parts = path.relative(this.root, abs).split(path.sep);
    if (parts.some(isHidden)) throw new FileError(`Hidden files and folders are not available: ${input}`);
  }

  /** Visible children of a folder, sorted by name. Symlinks are reported but never followed here. */
  private async children(abs: string, rel: string) {
    const dirents = await readdir(abs, { withFileTypes: true });
    return dirents
      .filter((d) => !isHidden(d.name))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((d) => ({
        name: d.name,
        abs: path.join(abs, d.name),
        rel: rel === "." ? d.name : `${rel}/${d.name}`,
        type: (d.isFile() ? "file" : d.isDirectory() ? "dir" : d.isSymbolicLink() ? "symlink" : "other") as EntryType,
      }));
  }
}

/** Converts a simple file-name pattern (`*` and `?` wildcards) to an anchored, case-insensitive RegExp. */
export function globToRegExp(pattern: string): RegExp {
  const source = pattern
    .split("")
    .map((ch) => (ch === "*" ? ".*" : ch === "?" ? "." : ch.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${source}$`, "i");
}

function looksBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, 8_000).includes(0);
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function clip(line: string): string {
  return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line;
}

function isHidden(name: string): boolean {
  return name.startsWith(".") && name !== "." && name !== "..";
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

function isNotFound(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}
