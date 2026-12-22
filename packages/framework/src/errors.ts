/**
 * One way to say what went wrong, which a script can read and which never shows the inside of
 * the service, and one way to say how an operation ended, which is never invented.
 */

/**
 * What kind of thing went wrong. A MINOR of the package may add a value, so a `switch` over an
 * `ErrorKind` needs a default case.
 */
export type ErrorKind =
  | "invalid"
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limited"
  | "unsupported"
  | "not_configured"
  | "dependency_failed"
  | "outcome_unknown"
  | "partly_done"
  | "unavailable"
  | "internal";

/** A `code` is stable, and is read by a script: lower case words joined by `_`. */
const CODE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

/**
 * The mark of an `AppError`, in the registry of symbols of the runtime, so that an error made by
 * one copy of the package is known by another. An application may load two copies.
 */
const MARK: unique symbol = Symbol.for("@middag-io/framework/AppError");

/** What `toJSON` gives: what may be shown, and nothing else. */
type PublicError = {
  kind: ErrorKind;
  code: string;
  message: string;
  fields?: readonly string[];
  retryAfterSeconds?: number;
};

/** Keeps a value out of the class fields, so that what was not given stays absent. */
function hold(error: AppError, key: "fields" | "retryAfterSeconds", value: unknown): void {
  Object.defineProperty(error, key, { value, enumerable: true });
}

/**
 * The error of an application. The failure of another system becomes one of these, with the
 * original in `cause`, which goes to the log and never to the answer.
 */
export class AppError extends Error {
  /**
   * Held aside, and never an own property of the error. A structured clone of an error
   * reads its `cause` whatever the enumerability, and `toJSON` never runs there, so this
   * is what keeps the answer of another system inside the process it arrived in.
   */
  readonly #cause: unknown;

  /** What kind of thing went wrong. The web adapter turns it into a status. */
  readonly kind: ErrorKind;
  /** Stable, in `snake_case`, and read by a script. */
  readonly code: string;
  /**
   * Declared and never defined as a field, so that a `fields` that was not given is absent from
   * the error, and not a key holding `undefined`.
   */
  declare readonly fields?: readonly string[];
  /** The same, for `retryAfterSeconds`. */
  declare readonly retryAfterSeconds?: number;

  constructor(options: {
    kind: ErrorKind;
    /** Stable, in `snake_case`. A `TypeError` refuses anything else. */
    code: string;
    /** Safe to show to a person: it never carries a value that was received. */
    message: string;
    /** The paths of the fields that are not valid, never their values. */
    fields?: readonly string[];
    /** How long to wait, in seconds, 0 or more. */
    retryAfterSeconds?: number;
    /** Goes to the log, never to the answer. */
    cause?: unknown;
  }) {
    super(options.message);
    this.#cause = options.cause;

    if (!CODE.test(options.code)) {
      throw new TypeError(
        `A code is stable and in snake_case, and this one is not: ${options.code}`,
      );
    }
    this.kind = options.kind;
    this.code = options.code;

    const fields: unknown = options.fields;
    if (fields !== undefined) {
      if (!Array.isArray(fields) || fields.some((path: unknown) => typeof path !== "string")) {
        throw new TypeError("The fields of an error are the paths of the fields, as texts.");
      }
      hold(this, "fields", Object.freeze([...(fields as readonly string[])]));
    }

    const seconds = options.retryAfterSeconds;
    if (seconds !== undefined) {
      if (!Number.isFinite(seconds) || seconds < 0) {
        throw new TypeError(`retryAfterSeconds is a count of seconds of 0 or more: ${seconds}`);
      }
      hold(this, "retryAfterSeconds", seconds);
    }
  }

  /** Goes to the log, never to an answer. */
  override get cause(): unknown {
    return this.#cause;
  }

  /**
   * What may be shown. The `cause` and the `stack` never leave by here, so an error written
   * as JSON carries nothing of the inside of the service. A structured clone does not go
   * through here at all: it carries the message and the stack, and no cause.
   */
  toJSON(): PublicError {
    const shown: PublicError = { kind: this.kind, code: this.code, message: this.message };
    if (this.fields !== undefined) shown.fields = this.fields;
    if (this.retryAfterSeconds !== undefined) shown.retryAfterSeconds = this.retryAfterSeconds;
    return shown;
  }
}

Object.defineProperty(AppError.prototype, MARK, { value: true });
Object.defineProperty(AppError.prototype, "name", {
  value: "AppError",
  writable: true,
  configurable: true,
});

/**
 * Whether a value is an error of ours. It reads the mark, not `instanceof`, because an
 * application may load two copies of the package. It fails closed: without the mark, a `code`
 * and a `kind`, the answer is `false`.
 */
export function isAppError(value: unknown): value is Error & { kind: ErrorKind; code: string } {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<PropertyKey, unknown>;
  return (
    candidate[MARK] === true &&
    typeof candidate["code"] === "string" &&
    typeof candidate["kind"] === "string"
  );
}

/**
 * How an operation ended. A time limit that was reached, or an answer that did not arrive, is
 * `unknown` when the effect may have happened, and `failed` when it certainly did not. A MINOR
 * of the package may add a value, so a `switch` over an `Outcome` needs a default case.
 */
export type Outcome =
  "done" | "partly_done" | "refused" | "failed" | "cancelled" | "accepted" | "unknown";

/** One thing that the operation changed, or tried to change. */
export interface Effect {
  /** What was changed, as the application names it, such as `invoice:7`. */
  target: string;
  /**
   * What happened to it. A MINOR of the package may add a value, so a `switch` over the change
   * of an `Effect` needs a default case.
   */
  change: "created" | "replaced" | "unchanged" | "skipped" | "collided" | "removed" | "failed";
}

/** What an operation answers: the outcome, what it changed, and what it has to say. */
export interface OperationResult<T> {
  /** How it ended. It is never invented: it follows the effects. */
  outcome: Outcome;
  /** What it gives back, or `null` when it gives nothing. */
  data: T | null;
  /** What it changed, or tried to change. */
  effects: readonly Effect[];
  /** Said to who called, and never changing the outcome. */
  warnings: readonly { code: string; message: string }[];
  /** The main one first, then the one of the cleanup. */
  errors: readonly { code: string; message: string }[];
}
