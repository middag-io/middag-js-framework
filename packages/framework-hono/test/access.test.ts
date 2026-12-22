import { expect, test } from "vitest";
import { z } from "zod";
import { reply, route } from "../src/index.js";
import type { Identity } from "../src/index.js";
import { bodyOf, harnessOf } from "./harness.js";

const ana: Identity = {
  actor: { type: "person", id: "ana" },
  customerRef: "cus_1",
  origin: "web",
};

const closed = route({
  method: "POST",
  path: "/v1/notes",
  access: "authenticated",
  body: z.strictObject({ text: z.string().min(1) }),
  run: async ({ body }, context) =>
    reply(201, {
      text: body.text,
      actor: context.actor,
      realActor: context.realActor ?? null,
      customerRef: context.customerRef,
      origin: context.origin,
    }),
});

const open = route({
  method: "POST",
  path: "/v1/open",
  access: "public",
  body: z.strictObject({ text: z.string().min(1) }),
  run: async (_input, context) => ({
    actor: context.actor,
    customerRef: context.customerRef,
    origin: context.origin,
  }),
});

function asking(path: string, body: unknown = { text: "hello" }): Request {
  return new Request(`https://x${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("with no credential and a wrong body, the answer is the 401", async () => {
  // The access comes before the input, so nobody learns what is wrong with a body they
  // were never allowed to send.
  const app = harnessOf({ routes: [closed] });
  const answer = await app.fetch(asking("/v1/notes", { wrong: true }));

  expect(answer.status).toBe(401);
  expect((await bodyOf(answer))["error"]).toMatchObject({ code: "unauthorized" });
});

test("an unknown address is a 404, credential or not, body or not", async () => {
  const app = harnessOf({
    routes: [closed],
    authenticate: async () => ana,
  });
  expect((await app.fetch(asking("/v1/nowhere", { wrong: true }))).status).toBe(404);
  expect((await app.fetch(new Request("https://x/v1/nowhere"))).status).toBe(404);
});

test("a known address with another method is a 404", async () => {
  const app = harnessOf({ routes: [closed], authenticate: async () => ana });
  expect((await app.fetch(new Request("https://x/v1/notes"))).status).toBe(404);
});

test("with no authenticate at all, a closed route is a 401", async () => {
  const app = harnessOf({ routes: [closed] });
  expect((await app.fetch(asking("/v1/notes"))).status).toBe(401);
});

test("the four fields of the identity reach run", async () => {
  const app = harnessOf({
    routes: [closed],
    authenticate: async () => ({
      actor: { type: "person", id: "ana" },
      realActor: { type: "system", id: "sup_1" },
      customerRef: "cus_1",
      origin: "web",
    }),
  });
  const answer = await app.fetch(asking("/v1/notes"));
  expect(answer.status).toBe(201);
  expect((await bodyOf(answer))["data"]).toEqual({
    text: "hello",
    actor: { type: "person", id: "ana" },
    realActor: { type: "system", id: "sup_1" },
    customerRef: "cus_1",
    origin: "web",
  });
});

test("a public route gets no actor, even with a good credential in the request", async () => {
  let asked = 0;
  const app = harnessOf({
    routes: [open],
    authenticate: async () => {
      asked += 1;
      return ana;
    },
  });
  const answer = await app.fetch(asking("/v1/open"));

  expect(asked).toBe(0);
  expect((await bodyOf(answer))["data"]).toEqual({
    actor: null,
    customerRef: null,
    origin: "api",
  });
});

test("an access that answers false is a 403, and one that throws follows the errors", async () => {
  const byRule = route({
    method: "GET",
    path: "/v1/ruled",
    access: (context) => context.actor?.id === "boss",
    run: async () => ({ seen: true }),
  });
  const refused = harnessOf({ routes: [byRule], authenticate: async () => ana });
  const answer = await refused.fetch(new Request("https://x/v1/ruled"));
  expect(answer.status).toBe(403);
  expect((await bodyOf(answer))["error"]).toMatchObject({ code: "forbidden" });

  const angry = route({
    method: "GET",
    path: "/v1/angry",
    access: () => {
      throw new Error("the rule broke");
    },
    run: async () => ({ seen: true }),
  });
  const broke = harnessOf({ routes: [angry], authenticate: async () => ana });
  expect((await broke.fetch(new Request("https://x/v1/angry"))).status).toBe(500);
});

test("refused is called for a 403 and never for a 401", async () => {
  const seen: { method: string; path: string }[] = [];
  const byRule = route({
    method: "GET",
    path: "/v1/invoices/:id",
    access: () => false,
    run: async () => ({ seen: true }),
  });

  const identified = harnessOf({
    routes: [byRule],
    authenticate: async () => ana,
    refused: (_context, one) => void seen.push(one),
  });
  expect((await identified.fetch(new Request("https://x/v1/invoices/inv_1"))).status).toBe(403);
  // The path is the one that was declared, with no value in it.
  expect(seen).toEqual([{ method: "GET", path: "/v1/invoices/:id" }]);

  const unknown = harnessOf({
    routes: [byRule],
    refused: (_context, one) => void seen.push(one),
  });
  expect((await unknown.fetch(new Request("https://x/v1/invoices/inv_1"))).status).toBe(401);
  expect(seen).toHaveLength(1);
});

test("a refused that fails is told, and the answer does not change", async () => {
  const byRule = route({
    method: "GET",
    path: "/v1/ruled",
    access: () => false,
    run: async () => ({ seen: true }),
  });
  const app = harnessOf({
    routes: [byRule],
    authenticate: async () => ana,
    refused: () => Promise.reject(new Error("the record broke")),
  });

  const answer = await app.fetch(new Request("https://x/v1/ruled"));
  expect(answer.status).toBe(403);
  expect((await bodyOf(answer))["error"]).toMatchObject({ code: "forbidden" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(app.lines.some((line) => line["event"] === "refused_failed")).toBe(true);
});

test("the promise of a refused goes to waitUntil when there is one", async () => {
  const waited: Promise<unknown>[] = [];
  const byRule = route({
    method: "GET",
    path: "/v1/ruled",
    access: () => false,
    run: async () => ({ seen: true }),
  });
  const app = harnessOf({
    routes: [byRule],
    authenticate: async () => ana,
    refused: async () => undefined,
  });

  await app.fetch(new Request("https://x/v1/ruled"), {
    waitUntil: (promise: Promise<unknown>) => waited.push(promise),
  });
  expect(waited).toHaveLength(1);
});
