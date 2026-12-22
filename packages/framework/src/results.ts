/** The four ways to build an `OperationResult`, and the cleanup that never hides an error. */
import { isAppError } from "./errors.js";
import type { Effect, OperationResult, Outcome } from "./errors.js";

/** One entry of `warnings` or of `errors`. */
type Entry = { code: string; message: string };

const NONE: readonly never[] = Object.freeze([]);

/**
 * What may be said of an error. An error that is not ours says `internal_error`, so nothing of
 * the original reaches who called.
 */
function entryOf(error: unknown): Entry {
  return isAppError(error)
    ? { code: error.code, message: error.message }
    : { code: "internal_error", message: "Internal error" };
}

/**
 * A copy of one effect, frozen. A copy, because the effect belongs to who called and is
 * not ours to freeze; frozen, because a result whose effects can be rewritten afterwards
 * says one thing to the code that reads it and another to the code that wrote it.
 */
function heldEffect(effect: Effect): Effect {
  return Object.freeze({ target: effect.target, change: effect.change });
}

/** The same, for a warning or an error. */
function heldEntry(entry: Entry): Entry {
  return Object.freeze({ code: entry.code, message: entry.message });
}

function build<T>(
  outcome: Outcome,
  data: T | null,
  effects: readonly Effect[],
  errors: readonly Entry[],
): OperationResult<T> {
  return Object.freeze({
    outcome,
    data,
    effects: Object.freeze(effects.map(heldEffect)),
    warnings: NONE,
    errors: Object.freeze(errors.map(heldEntry)),
  });
}

/**
 * The operation ended. It answers `partly_done` when an effect has the change `failed` or
 * `collided`, so a success is never said of something that did not happen.
 */
export function done<T>(data: T, effects: readonly Effect[] = []): OperationResult<T> {
  const ended = effects.some(({ change }) => change === "failed" || change === "collided");
  return build(ended ? "partly_done" : "done", data, effects, NONE);
}

/** The operation was refused, before any effect: a rule, a permission, an input. */
export function refused<T = never>(error: unknown): OperationResult<T> {
  return build<T>("refused", null, NONE, [entryOf(error)]);
}

/** The operation failed, and the effect certainly did not happen. */
export function failed<T = never>(
  error: unknown,
  effects: readonly Effect[] = [],
): OperationResult<T> {
  return build<T>("failed", null, effects, [entryOf(error)]);
}

/** The answer did not arrive, and the effect may have happened. It never becomes a failure alone. */
export function unknown<T = never>(
  error: unknown,
  effects: readonly Effect[] = [],
): OperationResult<T> {
  return build<T>("unknown", null, effects, [entryOf(error)]);
}

/**
 * Runs `cleanup` and answers the result. A cleanup that fails never leaves by here: `done`
 * becomes `partly_done`, every other outcome stays as it was, and the error of the cleanup
 * enters `errors` after the main one.
 */
export async function withCleanup<T>(
  result: OperationResult<T>,
  cleanup: () => void | Promise<void>,
): Promise<OperationResult<T>> {
  try {
    await cleanup();
    return result;
  } catch (error) {
    return Object.freeze({
      ...result,
      outcome: result.outcome === "done" ? "partly_done" : result.outcome,
      // Already held by `build`, and held again for a result a project made by hand.
      effects: Object.freeze(result.effects.map(heldEffect)),
      warnings: Object.freeze(result.warnings.map(heldEntry)),
      errors: Object.freeze([...result.errors, entryOf(error)].map(heldEntry)),
    });
  }
}
