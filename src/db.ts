import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS inboxes (
  id TEXT PRIMARY KEY,
  inspect_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inbox_id TEXT NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  query TEXT NOT NULL,
  headers TEXT NOT NULL,
  content_type TEXT,
  body TEXT,
  body_truncated INTEGER NOT NULL DEFAULT 0,
  source_ip TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS requests_inbox ON requests (inbox_id, id);
`;

export interface Inbox {
  id: string;
  inspectToken: string;
  createdAt: number;
  lastActivityAt: number;
}

export interface CapturedRequest {
  id: number;
  inboxId: string;
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  contentType: string | null;
  body: string | null;
  bodyTruncated: boolean;
  sourceIp: string;
  receivedAt: number;
}

interface RequestRow {
  id: number;
  inbox_id: string;
  method: string;
  path: string;
  query: string;
  headers: string;
  content_type: string | null;
  body: string | null;
  body_truncated: number;
  source_ip: string;
  received_at: number;
}

function toRequest(row: RequestRow): CapturedRequest {
  return {
    id: row.id,
    inboxId: row.inbox_id,
    method: row.method,
    path: row.path,
    query: JSON.parse(row.query),
    headers: JSON.parse(row.headers),
    contentType: row.content_type,
    body: row.body,
    bodyTruncated: row.body_truncated === 1,
    sourceIp: row.source_ip,
    receivedAt: row.received_at,
  };
}

export class InboxRepository {
  private readonly db: Database.Database;

  constructor(
    dbPath: string,
    private readonly maxRequestsPerInbox: number,
  ) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 5000");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(SCHEMA);
  }

  createInbox(input: { id: string; inspectToken: string }): Inbox {
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT INTO inboxes (id, inspect_token, created_at, last_activity_at)
         VALUES (@id, @inspectToken, @now, @now)`,
      )
      .run({ ...input, now });
    return { id: input.id, inspectToken: input.inspectToken, createdAt: now, lastActivityAt: now };
  }

  getInbox(id: string): Inbox | null {
    const row = this.db.prepare("SELECT * FROM inboxes WHERE id = ?").get(id) as
      | {
          id: string;
          inspect_token: string;
          created_at: number;
          last_activity_at: number;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      inspectToken: row.inspect_token,
      createdAt: row.created_at,
      lastActivityAt: row.last_activity_at,
    };
  }

  deleteInbox(id: string): boolean {
    return this.db.prepare("DELETE FROM inboxes WHERE id = ?").run(id).changes > 0;
  }

  /**
   * Stores a captured request, bumps inbox activity, and trims the inbox to
   * the newest `maxRequestsPerInbox` rows — all in one transaction.
   */
  insertRequest(input: Omit<CapturedRequest, "id" | "receivedAt">): CapturedRequest {
    const now = Math.floor(Date.now() / 1000);
    const insert = this.db.transaction(() => {
      const result = this.db
        .prepare(
          `INSERT INTO requests
             (inbox_id, method, path, query, headers, content_type, body, body_truncated, source_ip, received_at)
           VALUES (@inboxId, @method, @path, @query, @headers, @contentType, @body, @bodyTruncated, @sourceIp, @now)`,
        )
        .run({
          inboxId: input.inboxId,
          method: input.method,
          path: input.path,
          query: JSON.stringify(input.query),
          headers: JSON.stringify(input.headers),
          contentType: input.contentType,
          body: input.body,
          bodyTruncated: input.bodyTruncated ? 1 : 0,
          sourceIp: input.sourceIp,
          now,
        });
      this.db
        .prepare("UPDATE inboxes SET last_activity_at = ? WHERE id = ?")
        .run(now, input.inboxId);
      this.db
        .prepare(
          `DELETE FROM requests WHERE inbox_id = @inboxId AND id NOT IN (
             SELECT id FROM requests WHERE inbox_id = @inboxId ORDER BY id DESC LIMIT @keep
           )`,
        )
        .run({ inboxId: input.inboxId, keep: this.maxRequestsPerInbox });
      return result.lastInsertRowid as number;
    });
    const id = insert();
    return { ...input, id, receivedAt: now };
  }

  listRequests(inboxId: string, limit: number, beforeId?: number): CapturedRequest[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM requests
         WHERE inbox_id = @inboxId AND (@beforeId IS NULL OR id < @beforeId)
         ORDER BY id DESC LIMIT @limit`,
      )
      .all({ inboxId, beforeId: beforeId ?? null, limit }) as RequestRow[];
    return rows.map(toRequest);
  }

  getRequest(inboxId: string, requestId: number): CapturedRequest | null {
    const row = this.db
      .prepare("SELECT * FROM requests WHERE inbox_id = ? AND id = ?")
      .get(inboxId, requestId) as RequestRow | undefined;
    return row ? toRequest(row) : null;
  }

  countRequests(inboxId: string): number {
    return (
      this.db.prepare("SELECT COUNT(*) AS n FROM requests WHERE inbox_id = ?").get(inboxId) as {
        n: number;
      }
    ).n;
  }

  countInboxes(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM inboxes").get() as { n: number }).n;
  }

  /** Removes inboxes (and, via cascade, their requests) idle beyond the TTL. */
  sweepIdleInboxes(idleTtlSeconds: number): number {
    const cutoff = Math.floor(Date.now() / 1000) - idleTtlSeconds;
    return this.db.prepare("DELETE FROM inboxes WHERE last_activity_at < ?").run(cutoff).changes;
  }

  ping(): boolean {
    return this.db.prepare("SELECT 1 AS ok").get() !== undefined;
  }

  close(): void {
    this.db.close();
  }
}
