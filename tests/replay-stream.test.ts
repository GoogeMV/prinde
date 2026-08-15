import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInbox, testApp } from "./helpers.js";

let app: FastifyInstance;

beforeEach(async () => {
  app = await testApp();
});

afterEach(async () => {
  await app.close();
});

interface Received {
  method: string;
  headers: IncomingMessage["headers"];
  body: string;
}

/** A tiny real HTTP server standing in for the replay target. */
function targetServer(): Promise<{
  server: Server;
  url: string;
  received: Received[];
}> {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      received.push({ method: req.method ?? "", headers: req.headers, body });
      res.writeHead(200).end("ok");
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${port}/hook`, received });
    });
  });
}

describe("replay", () => {
  it("re-sends a captured request to the target", async () => {
    const inbox = await createInbox(app);
    await app.inject({
      method: "POST",
      url: `/in/${inbox.id}`,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "ping" }),
    });
    const list = await app.inject({
      method: "GET",
      url: `/api/inboxes/${inbox.id}/requests`,
      headers: { "x-inspect-token": inbox.inspectToken },
    });
    const requestId = list.json().items[0].id;

    const { server, url, received } = await targetServer();
    try {
      const res = await app.inject({
        method: "POST",
        url: `/api/inboxes/${inbox.id}/requests/${requestId}/replay`,
        headers: { "x-inspect-token": inbox.inspectToken },
        body: { targetUrl: url },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().delivered).toBe(true);
      expect(res.json().status).toBe(200);

      expect(received).toHaveLength(1);
      const hit = received[0];
      expect(hit?.method).toBe("POST");
      expect(hit?.headers["content-type"]).toBe("application/json");
      expect(hit?.headers["x-prinde-replay"]).toBe("1");
      expect(JSON.parse(hit?.body ?? "")).toEqual({ event: "ping" });
    } finally {
      server.close();
    }
  });

  it("rejects bad replay targets", async () => {
    const inbox = await createInbox(app);
    await app.inject({ method: "POST", url: `/in/${inbox.id}` });
    const list = await app.inject({
      method: "GET",
      url: `/api/inboxes/${inbox.id}/requests`,
      headers: { "x-inspect-token": inbox.inspectToken },
    });
    const requestId = list.json().items[0].id;

    for (const targetUrl of ["ftp://x", "not-a-url", "http://169.254.169.254/latest"]) {
      const res = await app.inject({
        method: "POST",
        url: `/api/inboxes/${inbox.id}/requests/${requestId}/replay`,
        headers: { "x-inspect-token": inbox.inspectToken },
        body: { targetUrl },
      });
      expect(res.statusCode).toBe(400);
    }
  });

  it("502s when the target is unreachable", async () => {
    const inbox = await createInbox(app);
    await app.inject({ method: "POST", url: `/in/${inbox.id}` });
    const list = await app.inject({
      method: "GET",
      url: `/api/inboxes/${inbox.id}/requests`,
      headers: { "x-inspect-token": inbox.inspectToken },
    });
    const res = await app.inject({
      method: "POST",
      url: `/api/inboxes/${inbox.id}/requests/${list.json().items[0].id}/replay`,
      headers: { "x-inspect-token": inbox.inspectToken },
      // Port 9 (discard) — nothing listens there.
      body: { targetUrl: "http://127.0.0.1:9/" },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json().delivered).toBe(false);
  });
});

describe("SSE stream", () => {
  it("pushes captured requests to a live subscriber", async () => {
    // SSE needs a real socket — inject() cannot consume a hijacked stream.
    await app.listen({ host: "127.0.0.1", port: 0 });
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    const created = await fetch(`${base}/api/inboxes`, { method: "POST" });
    const inbox = (await created.json()) as { id: string; inspectToken: string };

    const controller = new AbortController();
    const stream = await fetch(
      `${base}/api/inboxes/${inbox.id}/stream?token=${inbox.inspectToken}`,
      { signal: controller.signal },
    );
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toBe("text/event-stream");

    const reader = stream.body?.getReader();
    if (!reader) throw new Error("no stream body");
    const decoder = new TextDecoder();

    // First chunk is the retry directive sent on connect.
    let buffer = decoder.decode((await reader.read()).value);

    await fetch(`${base}/in/${inbox.id}/live-test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ n: 1 }),
    });

    while (!buffer.includes("event: request")) {
      const { value, done } = await reader.read();
      if (done) throw new Error("stream ended early");
      buffer += decoder.decode(value);
    }
    const data = buffer.split("data: ")[1]?.split("\n")[0];
    const event = JSON.parse(data ?? "");
    expect(event.path).toBe("/live-test");
    expect(event.method).toBe("POST");

    controller.abort();
  });

  it("401s a stream request with the wrong token", async () => {
    const inbox = await createInbox(app);
    const res = await app.inject({
      method: "GET",
      url: `/api/inboxes/${inbox.id}/stream?token=wrong`,
    });
    expect(res.statusCode).toBe(401);
  });
});
