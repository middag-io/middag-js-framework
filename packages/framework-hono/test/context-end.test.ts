/**
 * When the adapter closes what a request opened. The rule is one line and the cases are
 * four: after the last byte of the body, after what the request gave to `waitUntil()`, when
 * the client leaves, and when the route fails.
 */
import { expect, test } from "vitest";
import { onContextEnd } from "@middag-io/framework";
import type { Context } from "@middag-io/framework";
import { route } from "../src/index.js";
import type { Identity } from "../src/index.js";
import { harnessOf } from "./harness.js";

const ana: Identity = { actor: { type: "person", id: "p1" }, customerRef: null, origin: "web" };

/** Lets the microtasks and one turn of the timers run, so an end that was set off can run. */
async function settled(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** A route that opens something and says when it was closed. */
function opening(closed: string[], run?: (context: Context) => unknown) {
  return route({
    method: "GET",
    path: "/open",
    access: "public",
    run: async (_input, context: Context) => {
      onContextEnd(context, async () => void closed.push("closed"));
      return (run?.(context) ?? { opened: true }) as Record<string, unknown>;
    },
  });
}

/** A body that arrives in two pieces, with the second one held back. */
function inTwoPieces(): { answer: Response; sendTheRest: () => void } {
  let release!: () => void;
  const rest = new Promise<void>((resolve) => (release = resolve));
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      controller.enqueue(new TextEncoder().encode("first "));
      await rest;
      controller.enqueue(new TextEncoder().encode("second"));
      controller.close();
    },
  });
  return { answer: new Response(body, { status: 200 }), sendTheRest: () => release() };
}

test("what the route opened is closed when the answer has gone out", async () => {
  const closed: string[] = [];
  const app = harnessOf({ routes: [opening(closed)] });
  const answer = await app.fetch(new Request("http://t/open"));
  await answer.text();
  // The body is read, so the last byte has gone out.
  await settled();
  expect(closed).toEqual(["closed"]);
});

test("a body in two pieces is whole before the close", async () => {
  const closed: string[] = [];
  const pieces = inTwoPieces();
  const app = harnessOf({ routes: [opening(closed, () => pieces.answer)] });
  const answer = await app.fetch(new Request("http://t/open"));
  const reader = answer.body!.getReader();

  const first = await reader.read();
  expect(new TextDecoder().decode(first.value)).toBe("first ");
  // Half the body is out, and what the route opened is still open: a stream that is still
  // reading from a connection would find it closed under it.
  await settled();
  expect(closed).toEqual([]);

  pieces.sendTheRest();
  await reader.read();
  await reader.read();
  await settled();
  expect(closed).toEqual(["closed"]);
});

test("a client that leaves halfway still closes what was opened", async () => {
  const closed: string[] = [];
  const pieces = inTwoPieces();
  const app = harnessOf({ routes: [opening(closed, () => pieces.answer)] });
  const answer = await app.fetch(new Request("http://t/open"));
  const reader = answer.body!.getReader();
  await reader.read();
  expect(closed).toEqual([]);
  // The client gives up before the rest arrives.
  await reader.cancel();
  await settled();
  expect(closed).toEqual(["closed"]);
});

test("a route that fails still closes what it opened", async () => {
  const closed: string[] = [];
  const failing = route({
    method: "GET",
    path: "/fails",
    access: "public",
    run: async (_input, context: Context) => {
      onContextEnd(context, async () => void closed.push("closed"));
      throw new Error("halfway through");
    },
  });
  const app = harnessOf({ routes: [failing] });
  const answer = await app.fetch(new Request("http://t/fails"));
  expect(answer.status).toBe(500);
  await answer.text();
  await settled();
  expect(closed).toEqual(["closed"]);
});

test("the close waits for what the request gave to waitUntil", async () => {
  const order: string[] = [];
  let release!: () => void;
  const telling = new Promise<void>((resolve) => (release = resolve));
  const app = harnessOf({
    routes: [
      route({
        method: "GET",
        path: "/open",
        // An access that asks the database who this person may act for is the case of
        // middag-io/middag-js-framework#19: it opens something, and then refuses. The route
        // never runs, and what the access opened still has to be closed.
        access: (context: Context) => {
          onContextEnd(context, async () => void order.push("closed"));
          return false;
        },
        run: async () => ({ ok: true }),
      }),
    ],
    authenticate: async () => ana,
    // What tells of the refusal runs beside the answer, with `waitUntil`, and may still be
    // using the very connection that is about to close.
    refused: async () => {
      await telling;
      order.push("told");
    },
  });

  const answer = await app.fetch(new Request("http://t/open"));
  expect(answer.status).toBe(403);
  await answer.text();
  await settled();
  // The answer has gone out whole, and nothing was closed: the hook is still running.
  expect(order).toEqual([]);

  release();
  await settled();
  expect(order).toEqual(["told", "closed"]);
});

test("an access that opens something has it closed when it lets the route through", async () => {
  const closed: string[] = [];
  const app = harnessOf({
    routes: [
      route({
        method: "GET",
        path: "/open",
        access: (context: Context) => {
          onContextEnd(context, async () => void closed.push("of the access"));
          return true;
        },
        run: async (_input, context: Context) => {
          onContextEnd(context, async () => void closed.push("of the route"));
          return { ok: true };
        },
      }),
    ],
    authenticate: async () => ana,
  });
  const answer = await app.fetch(new Request("http://t/open"));
  expect(answer.status).toBe(200);
  await answer.text();
  await settled();
  expect(closed).toEqual(["of the route", "of the access"]);
});
