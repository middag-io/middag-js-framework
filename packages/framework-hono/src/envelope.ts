/** The three fields every JSON answer has, and the status that each kind of error gets. */
import type { ErrorKind } from "@middag-io/framework";

/** The status of each kind. A kind a MINOR adds, and anything else, is a 500. */
const STATUS: Readonly<Record<string, number>> = Object.freeze({
  invalid: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  unsupported: 501,
  not_configured: 503,
  dependency_failed: 502,
  outcome_unknown: 504,
  partly_done: 500,
  unavailable: 503,
  internal: 500,
});

/**
 * A status the adapter decided itself, for a refusal whose kind has no status of its own:
 * a body above the limit is `invalid`, and 413 and not 400.
 */
const OWN: unique symbol = Symbol.for("@middag-io/framework-hono/status");

/** Says what status one error answers with, whatever its kind says. */
export function withStatus<E extends object>(error: E, status: number): E {
  Object.defineProperty(error, OWN, { value: status });
  return error;
}

export function statusOf(error: { kind: ErrorKind | string }): number {
  const own = (error as Record<PropertyKey, unknown>)[OWN];
  if (typeof own === "number") return own;
  return STATUS[error.kind] ?? 500;
}

/** What went well. */
export function answered(data: unknown): { success: true; data: unknown; error: null } {
  return { success: true, data: data === undefined ? null : data, error: null };
}

/** What did not. `fields` is there only when there is something to say. */
export function refusedWith(error: {
  code: string;
  message: string;
  requestId: string;
  fields?: readonly string[];
}): {
  success: false;
  data: null;
  error: { code: string; message: string; requestId: string; fields?: readonly string[] };
} {
  const said: { code: string; message: string; requestId: string; fields?: readonly string[] } = {
    code: error.code,
    message: error.message,
    requestId: error.requestId,
  };
  if (error.fields !== undefined) said.fields = error.fields;
  return { success: false, data: null, error: said };
}
