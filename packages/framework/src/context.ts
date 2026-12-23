/** What every request and every run carries with it, and nothing more. */
import { AppError } from "./errors.js";
import type { Logger } from "./log.js";

/** A correlation follows one fact through other systems, so it has to survive a URL. */
const CORRELATION = /^[A-Za-z0-9_-]{1,64}$/;

/** Who is acting. */
export interface Actor {
  type: "person" | "system" | "job";
  id: string;
}

/**
 * Where the request or the run began. A MINOR of the package may add a value, so a `switch`
 * over an `Origin` needs a default case.
 */
export type Origin = "web" | "api" | "cli" | "job" | "schedule" | "system";

/** What a request or a run carries. It is made once and never changes. */
export interface Context {
  /** New for each request or run. */
  requestId: string;
  /** The same in every system the fact goes through. For tracing only: no rule reads it. */
  correlationId: string;
  origin: Origin;
  actor: Actor | null;
  /** Who acts in the name of `actor`. Absent when nobody does. */
  realActor?: Actor;
  customerRef: string | null;
  /** Already carrying the request and the correlation. */
  log: Logger;
  signal: AbortSignal;
}

/**
 * The list a context closes when it ends.
 *
 * It is a property of the context, keyed by a symbol of this module, and not an entry in a
 * map keyed by the context itself. The difference is the whole point: `{ ...context }` and
 * `{ ...context, customerRef }` copy own enumerable properties, symbols included, so a copy
 * and a context that extends one share this very object and end the same list, once. Keyed
 * by identity, each copy would have a list of its own and a connection would stay open
 * behind whichever copy nobody ended.
 *
 * It is invisible where a context is read: `Object.keys`, `JSON.stringify` and the log pass
 * over a symbol. `structuredClone` drops it rather than failing, and the clone is then a
 * context with no end — which is right, because what was registered belongs to the request
 * that opened it and not to a copy sent somewhere else.
 */
const END = Symbol("the end of a context");

/** What one context has to close, and whether it already did. */
interface Ending {
  closers: (() => Promise<void>)[];
  ended: boolean;
}

function endingOf(context: Context): Ending | undefined {
  return (context as Context & { [END]?: Ending })[END];
}

/**
 * For an adapter: runs once, when the context ends.
 *
 * It is called **before** the resource is opened, so that a promise nobody waited for
 * cannot open a connection that nobody closes. After the context has ended, and on a
 * context that was not made here and so ends nothing, it throws `context_ended`: a resource
 * registered there would never be closed, and failing is the only answer that says so.
 */
export function onContextEnd(context: Context, close: () => Promise<void>): void {
  const ending = endingOf(context);
  if (ending === undefined) {
    throw new AppError({
      kind: "internal",
      code: "context_ended",
      message: "This context ends nothing, so a resource registered here would never close",
    });
  }
  if (ending.ended) {
    throw new AppError({
      kind: "internal",
      code: "context_ended",
      message: "The context has ended, and what is registered now would never close",
    });
  }
  ending.closers.push(close);
}

/**
 * Closes what the context opened, in the reverse order of the opening, once.
 *
 * Reverse, because what was opened last may be standing on what was opened first. Once,
 * however many copies of the context ask for it. One that fails is written as
 * `context_end_failed` and does not stop the others: the rest of what is open matters more
 * than the first failure, and a close that throws has already lost the resource either way.
 */
export async function endContext(context: Context): Promise<void> {
  const ending = endingOf(context);
  if (ending === undefined || ending.ended) return;
  ending.ended = true;
  const closers = [...ending.closers].reverse();
  ending.closers = [];
  for (const close of closers) {
    try {
      await close();
    } catch (error) {
      context.log.log("error", "context_end_failed", { error });
    }
  }
}

/**
 * A copy of who is acting, frozen. A copy, because the object belongs to who called and is
 * not ours to freeze; frozen, because a context that can be changed halfway through a
 * request is a context that says one thing to the access and another to the log.
 */
function heldActor(actor: Actor): Actor {
  return Object.freeze({ type: actor.type, id: actor.id });
}

/** A signal that never aborts, for a run that nobody can stop. */
function neverStops(): AbortSignal {
  return new AbortController().signal;
}

/**
 * The context of a job, a schedule, a command or a test. In a request, the adapter makes it.
 */
export function createContext(options: {
  requestId: string;
  /** The request itself, when nobody gives one. */
  correlationId?: string;
  origin: Origin;
  log: Logger;
  actor?: Actor | null;
  realActor?: Actor;
  customerRef?: string | null;
  signal?: AbortSignal;
}): Context {
  const correlationId = options.correlationId ?? options.requestId;
  if (!CORRELATION.test(correlationId)) {
    throw new AppError({
      kind: "internal",
      code: "correlation_id_invalid",
      message: "A correlation is 1 to 64 letters, numbers, underscores or dashes",
    });
  }

  const given = options.actor ?? null;
  const actor = given === null ? null : heldActor(given);
  if (options.realActor !== undefined && actor === null) {
    throw new AppError({
      kind: "internal",
      code: "real_actor_alone",
      message: "A real actor acts in the name of an actor, and there is none",
    });
  }

  const context: Context = {
    requestId: options.requestId,
    correlationId,
    origin: options.origin,
    actor,
    customerRef: options.customerRef ?? null,
    log: options.log.with({ requestId: options.requestId, correlationId }),
    signal: options.signal ?? neverStops(),
  };
  // Absent, and not a key holding `undefined`, when nobody acts in the name of anybody.
  if (options.realActor !== undefined) context.realActor = heldActor(options.realActor);
  // Enumerable, so that a spread carries it: a copy of a context ends the same list.
  Object.defineProperty(context, END, {
    value: { closers: [], ended: false } satisfies Ending,
    enumerable: true,
  });
  return Object.freeze(context);
}
