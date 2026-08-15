# prinde

A webhook inbox ("prinde" = Romanian for "catches"): point any webhook at it,
then inspect, replay and live-stream what arrived. Built with the same bar as
its sibling project [`scurt`](../scurt): typed end-to-end, tested, rate-limited,
observable, containerized, CI-gated.

## How it's used

```bash
# 1. Create an inbox
curl -X POST http://localhost:8791/api/inboxes
# → { "id": "…", "ingestUrl": "http://localhost:8791/in/<id>", "inspectToken": "…" }

# 2. Point a webhook at the ingest URL — any method, any path suffix, any body
curl -X POST "http://localhost:8791/in/<id>/github/push?delivery=1" \
  -H 'content-type: application/json' -d '{"ref":"refs/heads/main"}'

# 3. Inspect what arrived
curl http://localhost:8791/api/inboxes/<id>/requests -H 'x-inspect-token: <token>'

# 4. Watch live (SSE)
curl -N "http://localhost:8791/api/inboxes/<id>/stream?token=<token>"

# 5. Re-send a captured request somewhere else
curl -X POST http://localhost:8791/api/inboxes/<id>/requests/<reqId>/replay \
  -H 'x-inspect-token: <token>' -H 'content-type: application/json' \
  -d '{"targetUrl":"http://localhost:3000/webhook"}'
```

## API

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/inboxes` | Create an inbox → ingest URL + inspect token |
| `ANY` | `/in/:inboxId[/*]` | Ingest: captures method, path, query, headers, body, source IP |
| `GET` | `/api/inboxes/:id` | Inbox metadata + request count |
| `GET` | `/api/inboxes/:id/requests` | List captured requests (paginated: `limit`, `before`) |
| `GET` | `/api/inboxes/:id/requests/:reqId` | Full captured request |
| `POST` | `/api/inboxes/:id/requests/:reqId/replay` | Re-send to `targetUrl`, report status + latency |
| `GET` | `/api/inboxes/:id/stream?token=` | Live SSE feed of incoming requests |
| `DELETE` | `/api/inboxes/:id` | Delete inbox and its requests |
| `GET` | `/healthz`, `/metrics` | Health + Prometheus metrics |

All `/api/inboxes/:id/*` reads require the `x-inspect-token` header (query
param for SSE, since `EventSource` cannot set headers).

## Design decisions

- **The ingest context replaces Fastify's content-type parsers** with a single
  raw-buffer parser, scoped to that plugin only. A webhook inbox must capture
  *invalid* payloads too — a malformed JSON body is exactly the kind of thing
  you set up an inbox to debug, so nothing is rejected at parse time.
- **Capability-based auth, no accounts**: the inbox id (in the ingest URL) is
  the write capability; the inspect token is the read capability. Knowing where
  to send webhooks does not let you read them.
- **Live streaming is SSE, not WebSockets** — the flow is strictly
  server-to-client, SSE works through proxies and `curl -N`, and reconnection
  (`retry:`) is built into the protocol. Heartbeats every 25s keep idle proxies
  from dropping the connection; an `sse_clients` gauge watches leakage.
- **The in-process bus is an explicit single-node boundary** — same boundary as
  SQLite storage; scaling out swaps `InboxBus` for a shared broker, and the
  interface is the seam.
- **Retention is bounded by design**: newest 500 requests per inbox (trimmed in
  the same transaction as the insert), bodies truncated at 64 KB (flagged),
  idle inboxes swept after 7 days. An unauthenticated capture service must not
  grow without limit.
- **Replay guards against the obvious SSRF footguns** (scheme allowlist, cloud
  metadata endpoints), sends a `x-prinde-replay: 1` marker, 10s timeout, and
  never buffers the target's response body.
- Everything else follows the house style of `scurt`: TypeBox schema-first
  validation, raw-SQL repository, two-tier rate limiting, Prometheus metrics
  with route-pattern labels, pino logs, graceful shutdown.

## Development

```bash
npm install
npm run dev        # tsx watch, http://localhost:8791 (dev .env)
npm test           # vitest — includes a real HTTP replay target and a live SSE test
npm run typecheck  # tsc --noEmit (strict)
npm run lint       # biome
```

Config via env: `PORT`, `HOST`, `BASE_URL`, `DB_PATH`, `LOG_LEVEL`,
`MAX_BODY_BYTES`, `MAX_REQUESTS_PER_INBOX`, `INBOX_IDLE_TTL_SECONDS`,
`RATE_LIMIT_GLOBAL_MAX`, `RATE_LIMIT_WINDOW_MS`.

## Docker & CI

```bash
docker build -t prinde .
docker run -p 8080:8080 -v prinde-data:/app/data prinde
```

Multi-stage build, unprivileged user, container healthcheck. GitHub Actions
runs typecheck, lint, tests and build on every push/PR, then builds the image
and smoke-tests it.
