import { Counter, collectDefaultMetrics, Gauge, Histogram, Registry } from "prom-client";

export interface Metrics {
  registry: Registry;
  httpRequestDuration: Histogram<"method" | "route" | "status">;
  inboxesCreated: Counter<string>;
  requestsCaptured: Counter<string>;
  replays: Counter<"outcome">;
  sseClients: Gauge<string>;
}

export function createMetrics(): Metrics {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });

  return {
    registry,
    httpRequestDuration: new Histogram({
      name: "http_request_duration_seconds",
      help: "HTTP request duration by method, route and status code",
      labelNames: ["method", "route", "status"],
      buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5],
      registers: [registry],
    }),
    inboxesCreated: new Counter({
      name: "inboxes_created_total",
      help: "Inboxes created",
      registers: [registry],
    }),
    requestsCaptured: new Counter({
      name: "requests_captured_total",
      help: "Webhook requests captured",
      registers: [registry],
    }),
    replays: new Counter({
      name: "replays_total",
      help: "Replay attempts by outcome",
      labelNames: ["outcome"],
      registers: [registry],
    }),
    sseClients: new Gauge({
      name: "sse_clients",
      help: "Currently connected SSE stream clients",
      registers: [registry],
    }),
  };
}
