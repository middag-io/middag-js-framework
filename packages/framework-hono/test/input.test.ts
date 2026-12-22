import { expect, test } from "vitest";
import { z } from "zod";
import { route } from "../src/index.js";
import { bodyOf, harnessOf } from "./harness.js";

const everything = route({
  method: "POST",
  path: "/v1/notes/:id",
  access: "public",
  params: z.object({ id: z.string().regex(/^note_[a-z0-9]+$/) }),
  query: z.object({ page: z.coerce.number().int().min(1), tag: z.array(z.string()).optional() }),
  body: z.strictObject({ text: z.string().min(1), to: z.email() }),
  run: async ({ params, query, body, rawBody }) => ({
    params,
    query,
    body,
    bytes: rawBody === null ? null : rawBody.length,
  }),
});

function sending(url: string, body: string, type = "application/json"): Request {
  return new Request(url, { method: "POST", headers: { "content-type": type }, body });
}

test("what passes the schemas reaches run, and a repeated key in the query is a list", async () => {
  const app = harnessOf({ routes: [everything] });
  const answer = await app.fetch(
    sending(
      "https://x/v1/notes/note_7?page=2&tag=a&tag=b",
      JSON.stringify({ text: "hello", to: "someone@example.com" }),
    ),
  );

  expect(answer.status).toBe(200);
  expect((await bodyOf(answer))["data"]).toMatchObject({
    params: { id: "note_7" },
    query: { page: 2, tag: ["a", "b"] },
    body: { text: "hello", to: "someone@example.com" },
  });
});

test("a wrong path, a wrong query and a wrong body each say their own fields", async () => {
  const app = harnessOf({ routes: [everything] });
  const good = JSON.stringify({ text: "hello", to: "someone@example.com" });

  const path = await app.fetch(sending("https://x/v1/notes/WRONG?page=1", good));
  expect(path.status).toBe(400);
  expect((await bodyOf(path))["error"]).toMatchObject({
    code: "validation_error",
    fields: ["id"],
  });

  const query = await app.fetch(sending("https://x/v1/notes/note_7?page=zero", good));
  expect((await bodyOf(query))["error"]).toMatchObject({ fields: ["page"] });

  const body = await app.fetch(
    sending("https://x/v1/notes/note_7?page=1", JSON.stringify({ text: "", to: "nobody" })),
  );
  expect((await bodyOf(body))["error"]).toMatchObject({ fields: ["text", "to"] });
});

test("neither a value nor what the schema library said reaches the answer", async () => {
  const app = harnessOf({ routes: [everything] });
  const answer = await app.fetch(
    sending(
      "https://x/v1/notes/note_7?page=1",
      JSON.stringify({ text: "SECRET-1", to: "SECRET-1", extra: "SECRET-1" }),
    ),
  );
  const written = JSON.stringify(await bodyOf(answer));
  expect(written).not.toContain("SECRET-1");
  expect(written).not.toContain("Invalid");
});

test("a body that is not JSON, or is broken, or is too large", async () => {
  const app = harnessOf({ routes: [everything], maxBodyBytes: 64 });

  const typed = await app.fetch(sending("https://x/v1/notes/note_7?page=1", "{}", "text/plain"));
  expect(typed.status).toBe(400);
  expect((await bodyOf(typed))["error"]).toMatchObject({ code: "content_type_invalid" });

  const broken = await app.fetch(sending("https://x/v1/notes/note_7?page=1", "{ not json"));
  expect(broken.status).toBe(400);
  expect((await bodyOf(broken))["error"]).toMatchObject({ code: "json_invalid" });

  const big = await app.fetch(
    sending(
      "https://x/v1/notes/note_7?page=1",
      JSON.stringify({ text: "a".repeat(200), to: "a@b.co" }),
    ),
  );
  expect(big.status).toBe(413);
  expect((await bodyOf(big))["error"]).toMatchObject({ code: "body_too_large" });
});

test("a body above the limit with no Content-Length is counted while it is read", async () => {
  const app = harnessOf({ routes: [everything], maxBodyBytes: 64 });
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < 10; at += 1)
        controller.enqueue(new TextEncoder().encode("a".repeat(20)));
      controller.close();
    },
  });
  const request = new Request("https://x/v1/notes/note_7?page=1", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: stream,
    // @ts-expect-error -- Node.js asks for this when the body is a stream; Workers does not.
    duplex: "half",
  });

  const answer = await app.fetch(request);
  expect(answer.status).toBe(413);
  expect(request.headers.get("content-length")).toBeNull();
});

test("rawBody has the exact bytes that were sent", async () => {
  const raw = route({
    method: "POST",
    path: "/v1/raw",
    access: "public",
    raw: true,
    run: async ({ rawBody, body }) => ({
      text: rawBody === null ? null : new TextDecoder().decode(rawBody),
      body: body ?? null,
    }),
  });
  const app = harnessOf({ routes: [raw] });
  // Spaces and an order of fields that `JSON.stringify` would not keep.
  const sent = '{  "b" : 2,\n  "a" : 1 }';
  const answer = await app.fetch(sending("https://x/v1/raw", sent, "text/plain"));

  expect((await bodyOf(answer))["data"]).toEqual({ text: sent, body: null });
});

test("with neither body nor raw, the body is not read and the stream is still there", async () => {
  let stillThere = false;
  const untouched = route({
    method: "POST",
    path: "/v1/untouched",
    access: "public",
    run: async ({ rawBody }, _context, c) => {
      stillThere = c.req.raw.body !== null && c.req.raw.bodyUsed === false;
      const read = await c.req.raw.text();
      return { rawBody, read };
    },
  });
  const app = harnessOf({ routes: [untouched] });
  const answer = await app.fetch(sending("https://x/v1/untouched", "hello", "text/plain"));

  expect(stillThere).toBe(true);
  expect((await bodyOf(answer))["data"]).toEqual({ rawBody: null, read: "hello" });
});

test("a route with a body also gets the bytes, and the limit holds for both", async () => {
  const withBoth = route({
    method: "POST",
    path: "/v1/both",
    access: "public",
    body: z.strictObject({ text: z.string() }),
    run: async ({ body, rawBody }) => ({
      text: body.text,
      bytes: rawBody === null ? null : rawBody.length,
    }),
  });
  const app = harnessOf({ routes: [withBoth] });
  const sent = '{"text":"hello"}';
  const answer = await app.fetch(sending("https://x/v1/both", sent));
  expect((await bodyOf(answer))["data"]).toEqual({ text: "hello", bytes: sent.length });
});

test("a raw route with no body at all gets no bytes and no complaint", async () => {
  const raw = route({
    method: "POST",
    path: "/v1/raw",
    access: "public",
    raw: true,
    run: async ({ rawBody }) => ({ bytes: rawBody === null ? null : rawBody.length }),
  });
  const app = harnessOf({ routes: [raw] });
  const answer = await app.fetch(new Request("https://x/v1/raw", { method: "POST" }));
  expect((await bodyOf(answer))["data"]).toEqual({ bytes: 0 });
});

test("a body with no content-type at all is refused like one of the wrong type", async () => {
  const app = harnessOf({ routes: [everything] });
  const answer = await app.fetch(
    new Request("https://x/v1/notes/note_7?page=1", { method: "POST", body: "{}" }),
  );
  expect(answer.status).toBe(400);
  expect((await bodyOf(answer))["error"]).toMatchObject({ code: "content_type_invalid" });
});

test("a schema that refuses the whole input, with no path, says no fields", async () => {
  const whole = route({
    method: "POST",
    path: "/v1/whole",
    access: "public",
    body: {
      "~standard": {
        version: 1,
        vendor: "hand",
        validate: () => ({ issues: [{ message: "the whole of it is wrong" }] }),
      },
    },
    run: async () => null,
  });
  const app = harnessOf({ routes: [whole] });
  const answer = await app.fetch(
    new Request("https://x/v1/whole", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }),
  );
  expect(answer.status).toBe(400);
  expect((await bodyOf(answer))["error"]).toEqual({
    code: "validation_error",
    message: "The input is not valid",
    requestId: answer.headers.get("X-Request-Id"),
  });
});

test("a path given as segments is named the same way as one given as keys", async () => {
  const segments = route({
    method: "POST",
    path: "/v1/segments",
    access: "public",
    body: {
      "~standard": {
        version: 1,
        vendor: "hand",
        validate: () => ({
          issues: [{ message: "no", path: [{ key: "contact" }, { key: "email" }] }],
        }),
      },
    },
    run: async () => null,
  });
  const app = harnessOf({ routes: [segments] });
  const answer = await app.fetch(
    new Request("https://x/v1/segments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }),
  );
  expect((await bodyOf(answer))["error"]).toMatchObject({ fields: ["contact.email"] });
});
