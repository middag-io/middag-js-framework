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
  return Object.freeze(context);
}
