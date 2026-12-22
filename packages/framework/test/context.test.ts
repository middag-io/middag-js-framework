import { expect, test } from "vitest";
import { createContext } from "../src/context.js";
import type { Actor } from "../src/context.js";
import { isAppError } from "../src/errors.js";
import type { AppError } from "../src/errors.js";
import { memoryLogger } from "../src/testing.js";

function refusedBy(make: () => unknown): AppError {
  try {
    make();
  } catch (error) {
    expect(isAppError(error)).toBe(true);
    return error as AppError;
  }
  throw new Error("createContext answered where it had to refuse");
}

test("what was not given is filled, and nothing is invented", () => {
  const log = memoryLogger();
  const context = createContext({ requestId: "req_1", origin: "api", log });

  expect(context.requestId).toBe("req_1");
  // The same fact through other systems; equal to the request when nobody gives one.
  expect(context.correlationId).toBe("req_1");
  expect(context.origin).toBe("api");
  expect(context.actor).toBeNull();
  expect(context.customerRef).toBeNull();
  expect(context.signal.aborted).toBe(false);
  expect("realActor" in context).toBe(false);
});

test("the log of a context says which request it is", () => {
  const log = memoryLogger();
  const context = createContext({
    requestId: "req_1",
    correlationId: "cor_1",
    origin: "job",
    log,
  });
  context.log.log("info", "started");

  expect(log.lines[0]).toMatchObject({
    event: "started",
    requestId: "req_1",
    correlationId: "cor_1",
  });
  // The logger it was given is untouched: it is `with`, not a change in place.
  log.log("info", "outside");
  expect(log.lines[1]).not.toHaveProperty("requestId");
});

test("a correlationId that is given is kept, and a wrong one is refused", () => {
  const log = memoryLogger();
  const taken = ["cor_1", "a", "A-b_9", "x".repeat(64)];
  for (const correlationId of taken) {
    expect(
      createContext({ requestId: "req_1", origin: "api", log, correlationId }).correlationId,
    ).toBe(correlationId);
  }
  for (const correlationId of ["", "x".repeat(65), "with space", "a/b", "a.b", "a:b"]) {
    const error = refusedBy(() =>
      createContext({ requestId: "req_1", origin: "api", log, correlationId }),
    );
    expect(error.kind).toBe("internal");
    expect(error.code).toBe("correlation_id_invalid");
  }
});

test("a requestId that could not be a correlationId is refused with it", () => {
  // The correlation follows the request when nobody gives one, so a request that cannot be
  // one is refused here rather than further away.
  const log = memoryLogger();
  const error = refusedBy(() => createContext({ requestId: "req 1", origin: "api", log }));
  expect(error.code).toBe("correlation_id_invalid");
});

test("realActor is who acts in the name of actor, and is refused alone", () => {
  const log = memoryLogger();
  const actor: Actor = { type: "person", id: "per_1" };
  const realActor: Actor = { type: "person", id: "per_2" };

  const both = createContext({ requestId: "req_1", origin: "web", log, actor, realActor });
  expect(both.actor).toEqual(actor);
  expect(both.realActor).toEqual(realActor);

  for (const options of [
    { requestId: "req_1", origin: "web" as const, log, realActor },
    { requestId: "req_1", origin: "web" as const, log, realActor, actor: null },
  ]) {
    const error = refusedBy(() => createContext(options));
    expect(error.kind).toBe("internal");
    expect(error.code).toBe("real_actor_alone");
  }
});

test("the signal that was given is the one that is there", () => {
  const log = memoryLogger();
  const control = new AbortController();
  const context = createContext({ requestId: "req_1", origin: "cli", log, signal: control.signal });
  expect(context.signal).toBe(control.signal);
  control.abort();
  expect(context.signal.aborted).toBe(true);
});

test("a context cannot be changed after it is made", () => {
  const log = memoryLogger();
  const context = createContext({ requestId: "req_1", origin: "system", log });
  expect(Object.isFrozen(context)).toBe(true);
  expect(() => {
    (context as { requestId: string }).requestId = "req_2";
  }).toThrow(TypeError);
  expect(() => {
    (context as { origin: string }).origin = "web";
  }).toThrow(TypeError);
});

test("every origin is taken, and a context without one does not compile", () => {
  const log = memoryLogger();
  for (const origin of ["web", "api", "cli", "job", "schedule", "system"] as const) {
    expect(createContext({ requestId: "req_1", origin, log }).origin).toBe(origin);
  }
  // @ts-expect-error -- `origin` is required and has no default.
  expect(() => createContext({ requestId: "req_1", log })).not.toThrow();
});

test("who acts cannot be swapped after the context is made", () => {
  // The first level being frozen is not enough: a listener, or anybody who kept the
  // object, would change who is acting halfway through the request.
  const log = memoryLogger();
  const actor: Actor = { type: "person", id: "ana" };
  const realActor: Actor = { type: "system", id: "sup_1" };
  const context = createContext({ requestId: "req_1", origin: "web", log, actor, realActor });

  expect(() => {
    (context.actor as Actor).id = "other";
  }).toThrow(TypeError);
  expect(() => {
    (context.realActor as Actor).type = "job";
  }).toThrow(TypeError);
  expect(context.actor).toEqual({ type: "person", id: "ana" });
});

test("the actor that was given is copied, and is left as it was", () => {
  // Freezing what we were given would freeze the caller's object, which is not ours to
  // freeze; and a later change to it may not reach the context either.
  const log = memoryLogger();
  const actor: Actor = { type: "person", id: "ana" };
  const context = createContext({ requestId: "req_1", origin: "web", log, actor });

  expect(Object.isFrozen(actor)).toBe(false);
  actor.id = "other";
  expect(context.actor).toEqual({ type: "person", id: "ana" });
});
