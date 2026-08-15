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

describe("POST /api/inboxes", () => {
  it("creates an inbox with ingest URL and inspect token", async () => {
    const inbox = await createInbox(app);
    expect(inbox.id).toMatch(/^[1-9A-HJ-NP-Za-km-z]{10}$/);
    expect(inbox.ingestUrl).toBe(`http://hooks.test/in/${inbox.id}`);
    expect(inbox.inspectToken).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("ingest", () => {
  it("captures a JSON POST with headers, query, body and subpath", async () => {
    const inbox = await createInbox(app);
    const res = await app.inject({
      method: "POST",
      url: `/in/${inbox.id}/github/push?delivery=abc`,
      headers: { "content-type": "application/json", "x-github-event": "push" },
      body: JSON.stringify({ ref: "refs/heads/main" }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);

    const list = await app.inject({
      method: "GET",
      url: `/api/inboxes/${inbox.id}/requests`,
      headers: { "x-inspect-token": inbox.inspectToken },
    });
    expect(list.json().items).toHaveLength(1);

    const detail = await app.inject({
      method: "GET",
      url: `/api/inboxes/${inbox.id}/requests/${list.json().items[0].id}`,
      headers: { "x-inspect-token": inbox.inspectToken },
    });
    const captured = detail.json();
    expect(captured.method).toBe("POST");
    expect(captured.path).toBe("/github/push");
    expect(captured.query).toEqual({ delivery: "abc" });
    expect(captured.headers["x-github-event"]).toBe("push");
    expect(JSON.parse(captured.body)).toEqual({ ref: "refs/heads/main" });
    expect(captured.bodyTruncated).toBe(false);
  });

  it("captures invalid JSON instead of rejecting it", async () => {
    const inbox = await createInbox(app);
    const res = await app.inject({
      method: "POST",
      url: `/in/${inbox.id}`,
      headers: { "content-type": "application/json" },
      body: "{not json at all",
    });
    expect(res.statusCode).toBe(200);
  });

  it("captures GET, PUT, DELETE and bodyless requests", async () => {
    const inbox = await createInbox(app);
    for (const method of ["GET", "PUT", "DELETE"] as const) {
      const res = await app.inject({ method, url: `/in/${inbox.id}` });
      expect(res.statusCode).toBe(200);
    }
    const list = await app.inject({
      method: "GET",
      url: `/api/inboxes/${inbox.id}/requests`,
      headers: { "x-inspect-token": inbox.inspectToken },
    });
    expect(
      list
        .json()
        .items.map((i: { method: string }) => i.method)
        .sort(),
    ).toEqual(["DELETE", "GET", "PUT"]);
  });

  it("truncates oversized bodies and flags them", async () => {
    const small = await testApp({ maxBodyBytes: 10 });
    try {
      const inbox = await createInbox(small);
      await small.inject({
        method: "POST",
        url: `/in/${inbox.id}`,
        headers: { "content-type": "text/plain" },
        body: "0123456789ABCDEF",
      });
      const list = await small.inject({
        method: "GET",
        url: `/api/inboxes/${inbox.id}/requests`,
        headers: { "x-inspect-token": inbox.inspectToken },
      });
      const detail = await small.inject({
        method: "GET",
        url: `/api/inboxes/${inbox.id}/requests/${list.json().items[0].id}`,
        headers: { "x-inspect-token": inbox.inspectToken },
      });
      expect(detail.json().body).toBe("0123456789");
      expect(detail.json().bodyTruncated).toBe(true);
    } finally {
      await small.close();
    }
  });

  it("404s for an unknown inbox", async () => {
    const res = await app.inject({ method: "POST", url: "/in/doesnotexist" });
    expect(res.statusCode).toBe(404);
  });
});

describe("auth", () => {
  it("rejects a wrong inspect token with 401 and a missing one with 400", async () => {
    const inbox = await createInbox(app);
    const wrong = await app.inject({
      method: "GET",
      url: `/api/inboxes/${inbox.id}/requests`,
      headers: { "x-inspect-token": "wrong" },
    });
    expect(wrong.statusCode).toBe(401);

    const missing = await app.inject({
      method: "GET",
      url: `/api/inboxes/${inbox.id}/requests`,
    });
    expect(missing.statusCode).toBe(400);
  });
});

describe("retention", () => {
  it("keeps only the newest N requests per inbox", async () => {
    const capped = await testApp({ maxRequestsPerInbox: 3 });
    try {
      const inbox = await createInbox(capped);
      for (let i = 1; i <= 5; i++) {
        await capped.inject({ method: "POST", url: `/in/${inbox.id}/${i}` });
      }
      const list = await capped.inject({
        method: "GET",
        url: `/api/inboxes/${inbox.id}/requests`,
        headers: { "x-inspect-token": inbox.inspectToken },
      });
      const paths = list.json().items.map((i: { path: string }) => i.path);
      expect(paths).toEqual(["/5", "/4", "/3"]);
    } finally {
      await capped.close();
    }
  });
});

describe("DELETE /api/inboxes/:id", () => {
  it("deletes the inbox and cascades to its requests", async () => {
    const inbox = await createInbox(app);
    await app.inject({ method: "POST", url: `/in/${inbox.id}` });

    const del = await app.inject({
      method: "DELETE",
      url: `/api/inboxes/${inbox.id}`,
      headers: { "x-inspect-token": inbox.inspectToken },
    });
    expect(del.statusCode).toBe(204);

    const gone = await app.inject({ method: "POST", url: `/in/${inbox.id}` });
    expect(gone.statusCode).toBe(404);
  });
});

describe("sweep", () => {
  it("removes idle inboxes only", async () => {
    const inbox = await createInbox(app);
    expect(app.repo.sweepIdleInboxes(3600)).toBe(0);
    expect(app.repo.getInbox(inbox.id)).not.toBeNull();
    // A negative TTL puts the cutoff in the future, making everything idle.
    expect(app.repo.sweepIdleInboxes(-1)).toBe(1);
    expect(app.repo.getInbox(inbox.id)).toBeNull();
  });
});
