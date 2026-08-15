import rateLimit from "@fastify/rate-limit";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import Fastify, { type FastifyInstance } from "fastify";
import type { Config } from "./config.js";
import { InboxRepository } from "./db.js";
import { InboxBus } from "./lib/bus.js";
import { createMetrics, type Metrics } from "./metrics.js";
import { inboxRoutes } from "./routes/inboxes.js";
import { ingestRoutes } from "./routes/ingest.js";
import { streamRoutes } from "./routes/stream.js";
import { systemRoutes } from "./routes/system.js";

declare module "fastify" {
  interface FastifyInstance {
    repo: InboxRepository;
    config: Config;
    metrics: Metrics;
    bus: InboxBus;
  }
}

export async function buildApp(config: Config): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: config.logLevel },
    trustProxy: true,
    // Hard ceiling; captured bodies are additionally truncated at
    // config.maxBodyBytes when stored.
    bodyLimit: 1024 * 1024,
  }).withTypeProvider<TypeBoxTypeProvider>();

  app.decorate("repo", new InboxRepository(config.dbPath, config.maxRequestsPerInbox));
  app.decorate("config", config);
  app.decorate("metrics", createMetrics());
  app.decorate("bus", new InboxBus());

  await app.register(rateLimit, {
    global: true,
    max: config.rateLimit.globalMax,
    timeWindow: config.rateLimit.windowMs,
  });

  app.addHook("onResponse", (request, reply, done) => {
    app.metrics.httpRequestDuration.observe(
      {
        method: request.method,
        route: request.routeOptions.url ?? "unmatched",
        status: reply.statusCode,
      },
      reply.elapsedTime / 1000,
    );
    done();
  });

  app.addHook("onClose", async (instance) => {
    instance.repo.close();
  });

  await app.register(systemRoutes);
  await app.register(inboxRoutes, { prefix: "/api" });
  await app.register(streamRoutes, { prefix: "/api" });
  await app.register(ingestRoutes);

  return app;
}
