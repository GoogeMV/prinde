export interface Config {
  host: string;
  port: number;
  /** Public origin used to build ingest URLs, e.g. https://prinde.example.com */
  baseUrl: string;
  dbPath: string;
  logLevel: string;
  /** Captured request bodies are truncated beyond this size. */
  maxBodyBytes: number;
  /** Per inbox, only the newest N requests are kept. */
  maxRequestsPerInbox: number;
  /** Inboxes idle longer than this are swept. */
  inboxIdleTtlSeconds: number;
  rateLimit: {
    globalMax: number;
    windowMs: number;
  };
}

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`);
  }
  return value;
}

export function loadConfig(): Config {
  const port = intFromEnv("PORT", 8081);
  return {
    host: process.env.HOST ?? "0.0.0.0",
    port,
    baseUrl: (process.env.BASE_URL ?? `http://localhost:${port}`).replace(/\/+$/, ""),
    dbPath: process.env.DB_PATH ?? "data/prinde.db",
    logLevel: process.env.LOG_LEVEL ?? "info",
    maxBodyBytes: intFromEnv("MAX_BODY_BYTES", 64 * 1024),
    maxRequestsPerInbox: intFromEnv("MAX_REQUESTS_PER_INBOX", 500),
    inboxIdleTtlSeconds: intFromEnv("INBOX_IDLE_TTL_SECONDS", 7 * 24 * 3600),
    rateLimit: {
      globalMax: intFromEnv("RATE_LIMIT_GLOBAL_MAX", 600),
      windowMs: intFromEnv("RATE_LIMIT_WINDOW_MS", 60_000),
    },
  };
}
