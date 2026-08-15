import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";

/** Headers that are transport plumbing, not webhook payload — not worth storing. */
const SKIPPED_HEADERS = new Set(["connection", "keep-alive", "transfer-encoding"]);

const ingestParams = Type.Object({
  inboxId: Type.String({ minLength: 1, maxLength: 32 }),
  "*": Type.Optional(Type.String()),
});

export const ingestRoutes: FastifyPluginAsyncTypebox = async (app) => {
  // This context captures *anything*: replace the parsers so every
  // content type (including invalid JSON) arrives as a raw Buffer instead
  // of being rejected before the handler runs.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) => {
    done(null, body);
  });

  for (const url of ["/in/:inboxId", "/in/:inboxId/*"]) {
    app.route({
      method: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      url,
      schema: { params: ingestParams },
      handler: async (request, reply) => {
        const { inboxId } = request.params;
        const inbox = app.repo.getInbox(inboxId);
        if (!inbox) return reply.code(404).send({ error: "unknown inbox" });

        const raw = Buffer.isBuffer(request.body) ? request.body : null;
        const truncated = raw !== null && raw.length > app.config.maxBodyBytes;
        const body =
          raw === null ? null : raw.subarray(0, app.config.maxBodyBytes).toString("utf8");

        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(request.headers)) {
          if (SKIPPED_HEADERS.has(name) || value === undefined) continue;
          headers[name] = Array.isArray(value) ? value.join(", ") : value;
        }

        const captured = app.repo.insertRequest({
          inboxId,
          method: request.method,
          path: `/${request.params["*"] ?? ""}`,
          query: request.query as Record<string, string>,
          headers,
          contentType: request.headers["content-type"] ?? null,
          body,
          bodyTruncated: truncated,
          sourceIp: request.ip,
        });

        app.metrics.requestsCaptured.inc();
        app.bus.publish(captured);
        return reply.code(200).send({ ok: true, id: captured.id });
      },
    });
  }
};
