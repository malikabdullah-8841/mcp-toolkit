import Database from "better-sqlite3";

export type SqlValue = string | number | bigint | Buffer | null;

export interface QueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
}

export interface TableInfo {
  name: string;
  type: "table" | "view";
  columns: { name: string; type: string; notNull: boolean; primaryKey: boolean }[];
}

export class QueryError extends Error {
  override name = "QueryError";
}

/**
 * A SQLite database opened for reading only. Writes are blocked three ways:
 * the file is opened read-only, `query_only` is switched on, and every
 * statement must report itself as read-only before it runs.
 */
export class ReadOnlyDatabase {
  readonly #db: Database.Database;

  constructor(path: string) {
    this.#db = new Database(path, { readonly: true, fileMustExist: true });
    this.#db.pragma("query_only = ON");
  }

  query(sql: string, params: SqlValue[] = [], maxRows = 500): QueryResult {
    const text = sql.trim();
    if (text === "") throw new QueryError("Query is empty");

    let stmt: Database.Statement;
    try {
      stmt = this.#db.prepare(text);
    } catch (err) {
      throw new QueryError(messageOf(err));
    }
    if (!stmt.readonly) {
      throw new QueryError("Only read-only statements (SELECT, WITH, read-only PRAGMA, EXPLAIN) are allowed");
    }
    if (!stmt.reader) {
      throw new QueryError("Statement returns no rows; use a SELECT");
    }

    stmt.safeIntegers(true);
    const columns = stmt.columns().map((c) => c.name);
    const rows: Record<string, unknown>[] = [];
    let truncated = false;
    try {
      for (const row of stmt.iterate(...params) as Iterable<Record<string, unknown>>) {
        if (rows.length === maxRows) {
          truncated = true;
          break;
        }
        rows.push(toJsonSafe(row));
      }
    } catch (err) {
      throw new QueryError(messageOf(err));
    }
    return { columns, rows, rowCount: rows.length, truncated };
  }

  tables(): TableInfo[] {
    const objects = this.#db
      .prepare(
        `SELECT name, type FROM sqlite_schema
         WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
         ORDER BY name`,
      )
      .all() as { name: string; type: "table" | "view" }[];

    return objects.map(({ name, type }) => {
      const cols = this.#db.prepare("SELECT * FROM pragma_table_info(?)").all(name) as {
        name: string;
        type: string;
        notnull: number;
        pk: number;
      }[];
      return {
        name,
        type,
        columns: cols.map((c) => ({
          name: c.name,
          type: c.type,
          notNull: c.notnull === 1,
          primaryKey: c.pk > 0,
        })),
      };
    });
  }

  close(): void {
    this.#db.close();
  }
}

function toJsonSafe(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (typeof value === "bigint") {
      // Integers beyond 2^53 would lose digits as JS numbers, so they are returned as strings.
      out[key] = value >= Number.MIN_SAFE_INTEGER && value <= Number.MAX_SAFE_INTEGER ? Number(value) : value.toString();
    } else if (Buffer.isBuffer(value)) out[key] = { blob: value.toString("base64"), bytes: value.length };
    else out[key] = value;
  }
  return out;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
