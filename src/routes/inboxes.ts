import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import type { FastifyReply } from "fastify";
import type { CapturedRequest, Inbox } from "../db.js";
import { generateInboxId, generateInspectToken } from "../lib/ids.js";
import { validateReplayTarget } from "../lib/replay.js";

const inboxParams = Type.Object({ inboxId: Type.String({ minLength: 1, maxLength: 32 }) });
const requestParams = Type.Object({
  inboxId: Type.String({ minLength: 1, maxLength: 32 }),
  requestId: Type.Integer({ minimum: 1 }),
});
const inspectHeaders = Type.Object({ "x-inspect-token": Type.String({ minLength: 1 }) });

const REPLAY_TIMEOUT_MS = 10_000;

function requestSummary(r: CapturedRequest) {
  return {
    id: r.id,
    method: r.method,
    path: r.path,
    contentType: r.contentType,
    sourceIp: r.sourceIp,
    receivedAt: r.receivedAt,
    bodyTruncated: r.bodyTruncated,
  };
}

export const inboxRoutes: FastifyPluginAsyncTypebox = async (app) => {
  /** 404 for unknown inboxes, 401 for a wrong token, null reply means authorized. */
  function authorize(inboxId: string, token: string, reply: FastifyReply): Inbox | null {
    const inbox = app.repo.getInbox(inboxId);
    if (!inbox) {
      void reply.code(404).send({ error: "unknown inbox" });
      return null;
    }
    if (inbox.inspectToken !== token) {
      void reply.code(401).send({ error: "wrong inspect token" });
      return null;
    }
    return inbox;
  }

  app.post("/inboxes", async (_request, reply) => {
    const inbox = app.repo.createInbox({
      id: generateInboxId(),
      inspectToken: generateInspectToken(),
    });
    app.metrics.inboxesCreated.inc();
    return reply.code(201).send({
      id: inbox.id,
      ingestUrl: `${app.config.baseUrl}/in/${inbox.id}`,
      inspectToken: inbox.inspectToken,
      createdAt: inbox.createdAt,
    });
  });

  app.get(
    "/inboxes/:inboxId",
    { schema: { params: inboxParams, headers: inspectHeaders } },
    async (request, reply) => {
      const inbox = authorize(request.params.inboxId, request.headers["x-inspect-token"], reply);
      if (!inbox) return;
      return {
        id: inbox.id,
        ingestUrl: `${app.config.baseUrl}/in/${inbox.id}`,
        createdAt: inbox.createdAt,
        lastActivityAt: inbox.lastActivityAt,
        requestCount: app.repo.countRequests(inbox.id),
      };
    },
  );

  app.get(
    "/inboxes/:inboxId/requests",
    {
      schema: {
        params: inboxParams,
        headers: inspectHeaders,
        querystring: Type.Object({
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
          before: Type.Optional(Type.Integer({ minimum: 1 })),
        }),
      },
    },
    async (request, reply) => {
      const inbox = authorize(request.params.inboxId, request.headers["x-inspect-token"], reply);
      if (!inbox) return;
      const items = app.repo.listRequests(
        inbox.id,
        request.query.limit ?? 50,
        request.query.before,
      );
      return { items: items.map(requestSummary) };
    },
  );

  app.get(
    "/inboxes/:inboxId/requests/:requestId",
    { schema: { params: requestParams, headers: inspectHeaders } },
    async (request, reply) => {
      const inbox = authorize(request.params.inboxId, request.headers["x-inspect-token"], reply);
      if (!inbox) return;
      const captured = app.repo.getRequest(inbox.id, request.params.requestId);
      if (!captured) return reply.code(404).send({ error: "unknown request" });
      return captured;
    },
  );

  app.delete(
    "/inboxes/:inboxId",
    { schema: { params: inboxParams, headers: inspectHeaders } },
    async (request, reply) => {
      const inbox = authorize(request.params.inboxId, request.headers["x-inspect-token"], reply);
      if (!inbox) return;
      app.repo.deleteInbox(inbox.id);
      return reply.code(204).send();
    },
  );

  app.post(
    "/inboxes/:inboxId/requests/:requestId/replay",
    {
      schema: {
        params: requestParams,
        headers: inspectHeaders,
        body: Type.Object({ targetUrl: Type.String({ minLength: 1, maxLength: 2048 }) }),
      },
    },
    async (request, reply) => {
      const inbox = authorize(request.params.inboxId, request.headers["x-inspect-token"], reply);
      if (!inbox) return;
      const captured = app.repo.getRequest(inbox.id, request.params.requestId);
      if (!captured) return reply.code(404).send({ error: "unknown request" });

      const targetError = validateReplayTarget(request.body.targetUrl);
      if (targetError) return reply.code(400).send({ error: targetError });

      const headers: Record<string, string> = { "x-prinde-replay": "1" };
      if (captured.contentType) headers["content-type"] = captured.contentType;

      const startedAt = Date.now();
      try {
        const res = await fetch(request.body.targetUrl, {
          method: captured.method,
          headers,
          body:
            captured.body !== null && !["GET", "HEAD", "OPTIONS"].includes(captured.method)
              ? captured.body
              : null,
          signal: AbortSignal.timeout(REPLAY_TIMEOUT_MS),
          redirect: "manual",
        });
        // Don't buffer the target's response — status is all we report.
        await res.body?.cancel();
        app.metrics.replays.inc({ outcome: "delivered" });
        return { delivered: true, status: res.status, durationMs: Date.now() - startedAt };
      } catch (err) {
        app.metrics.replays.inc({ outcome: "failed" });
        return reply.code(502).send({
          delivered: false,
          error: err instanceof Error ? err.message : "replay failed",
          durationMs: Date.now() - startedAt,
        });
      }
    },
  );
};
