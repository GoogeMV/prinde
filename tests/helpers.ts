import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import type { Config } from "../src/config.js";

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    host: "127.0.0.1",
    port: 0,
    baseUrl: "http://hooks.test",
    dbPath: ":memory:",
    logLevel: "silent",
    maxBodyBytes: 64 * 1024,
    maxRequestsPerInbox: 500,
    inboxIdleTtlSeconds: 7 * 24 * 3600,
    rateLimit: { globalMax: 10_000, windowMs: 60_000 },
    ...overrides,
  };
}

export async function testApp(overrides: Partial<Config> = {}): Promise<FastifyInstance> {
  return buildApp(testConfig(overrides));
}

export async function createInbox(
  app: FastifyInstance,
): Promise<{ id: string; ingestUrl: string; inspectToken: string }> {
  const res = await app.inject({ method: "POST", url: "/api/inboxes" });
  if (res.statusCode !== 201) {
    throw new Error(`inbox creation failed: ${res.statusCode} ${res.body}`);
  }
  return res.json();
}
