import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";

const HEARTBEAT_MS = 25_000;

export const streamRoutes: FastifyPluginAsyncTypebox = async (app) => {
  // EventSource cannot set headers, so the token travels as a query param.
  app.get(
    "/inboxes/:inboxId/stream",
    {
      config: { rateLimit: false },
      schema: {
        params: Type.Object({ inboxId: Type.String({ minLength: 1, maxLength: 32 }) }),
        querystring: Type.Object({ token: Type.String({ minLength: 1 }) }),
      },
    },
    async (request, reply) => {
      const inbox = app.repo.getInbox(request.params.inboxId);
      if (!inbox) return reply.code(404).send({ error: "unknown inbox" });
      if (inbox.inspectToken !== request.query.token) {
        return reply.code(401).send({ error: "wrong inspect token" });
      }

      reply.hijack();
      reply.raw.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      reply.raw.write("retry: 3000\n\n");
      app.metrics.sseClients.inc();

      const heartbeat = setInterval(() => {
        reply.raw.write(":hb\n\n");
      }, HEARTBEAT_MS);

      const unsubscribe = app.bus.subscribe(inbox.id, (captured) => {
        reply.raw.write(`event: request\ndata: ${JSON.stringify(captured)}\n\n`);
      });

      request.raw.on("close", () => {
        clearInterval(heartbeat);
        unsubscribe();
        app.metrics.sseClients.dec();
        reply.raw.end();
      });
    },
  );
};
