import { expect, test } from "vitest";
import { createContext, endContext, onContextEnd } from "@middag-io/framework";
import { createContext as source, endContext as endSource } from "../src/context.js";
import { onContextEnd as onSource } from "../src/context.js";
import type { Context } from "../src/context.js";
import { isAppError } from "../src/errors.js";
import type { AppError } from "../src/errors.js";
import { memoryLogger } from "../src/testing.js";

/**
 * A context and the logger behind it. The logger is kept apart on purpose: `context.log` is
 * the one the context made, with the request on every line, and a helper that replaced it
 * would hide exactly what the last test here reads.
 */
function aContext(): { context: Context; written: () => readonly Record<string, unknown>[] } {
  const log = memoryLogger();
  const context = source({ requestId: "req_1", origin: "api", log });
  return { context, written: () => log.lines };
}

function refusedBy(run: () => unknown): AppError {
  try {
    run();
  } catch (error) {
    expect(isAppError(error)).toBe(true);
    return error as AppError;
  }
  throw new Error("it answered where it had to refuse");
}

test("the package answers by its name", () => {
  expect(typeof onContextEnd).toBe("function");
  expect(typeof endContext).toBe("function");
  expect(typeof createContext).toBe("function");
});

test("what was opened last is closed first", async () => {
  const { context } = aContext();
  const closed: string[] = [];
  onSource(context, async () => void closed.push("pool"));
  onSource(context, async () => void closed.push("connection"));
  onSource(context, async () => void closed.push("statement"));
  await endSource(context);
  // Reverse, because what was opened last may be standing on what was opened first.
  expect(closed).toEqual(["statement", "connection", "pool"]);
});

test("a close that fails is written down and does not stop the others", async () => {
  const { context, written } = aContext();
  const closed: string[] = [];
  onSource(context, async () => void closed.push("first"));
  onSource(context, async () => {
    throw new Error("the socket was already gone");
  });
  onSource(context, async () => void closed.push("third"));
  await endSource(context);
  expect(closed).toEqual(["third", "first"]);
  const events = written().map((line) => line["event"]);
  expect(events).toContain("context_end_failed");
  expect(events.filter((event) => event === "context_end_failed")).toHaveLength(1);
});

test("ending twice closes once", async () => {
  const { context } = aContext();
  let closed = 0;
  onSource(context, async () => void (closed += 1));
  await endSource(context);
  await endSource(context);
  await endSource(context);
  expect(closed).toBe(1);
});

test("a copy of a context ends the same list, once", async () => {
  const { context } = aContext();
  let closed = 0;
  onSource(context, async () => void (closed += 1));
  // `{ ...context }` is what an adapter writes without thinking about it. Keyed by the
  // identity of the object, the copy would have a list of its own and the connection would
  // stay open behind whichever copy nobody ended.
  await endSource({ ...context });
  expect(closed).toBe(1);
  await endSource(context);
  expect(closed).toBe(1);
});

test("a context that extends another ends the same list, once", async () => {
  const { context } = aContext();
  let closed = 0;
  onSource(context, async () => void (closed += 1));
  const ofACustomer: Context = { ...context, customerRef: "school-a" };
  await endSource(ofACustomer);
  expect(closed).toBe(1);
  await endSource(context);
  expect(closed).toBe(1);
});

test("a copy registers into the same list as the context it came from", async () => {
  const { context } = aContext();
  const closed: string[] = [];
  onSource(context, async () => void closed.push("of the context"));
  onSource({ ...context }, async () => void closed.push("of the copy"));
  await endSource(context);
  expect(closed).toEqual(["of the copy", "of the context"]);
});

test("registering after the end is refused", async () => {
  const { context } = aContext();
  await endSource(context);
  const refused = refusedBy(() => onSource(context, async () => undefined));
  expect(refused.code).toBe("context_ended");
  expect(refused.kind).toBe("internal");
});

test("registering after the end of a copy is refused on the original too", async () => {
  const { context } = aContext();
  await endSource({ ...context });
  expect(refusedBy(() => onSource(context, async () => undefined)).code).toBe("context_ended");
});

test("a context that was not made here ends nothing, and says so", async () => {
  const { context } = aContext();
  // What `structuredClone` gives back: the same fields, and none of the end. A resource
  // registered here would never be closed, so it is refused rather than accepted and lost.
  const clone = structuredClone({ ...context, log: undefined, signal: undefined });
  const detached = { ...clone, log: context.log, signal: context.signal } as Context;
  expect(refusedBy(() => onSource(detached, async () => undefined)).code).toBe("context_ended");
  // And ending it is quiet: there was never anything to close.
  await expect(endSource(detached)).resolves.toBeUndefined();
});

test("the end is invisible to whoever reads a context", () => {
  const { context } = aContext();
  onSource(context, async () => undefined);
  expect(Object.keys(context)).not.toContain("END");
  expect(JSON.stringify({ ...context, log: null, signal: null })).not.toContain("closers");
});

test("what a close throws is written with the line of the request", async () => {
  const { context, written } = aContext();
  onSource(context, async () => {
    throw new Error("gone");
  });
  await endSource(context);
  const line = written().find((one) => one["event"] === "context_end_failed");
  expect(line?.["requestId"]).toBe("req_1");
});
