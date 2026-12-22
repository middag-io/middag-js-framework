/**
 * One way to say what went wrong, which a script can read and which never shows the inside of
 * the service, and one way to say how an operation ended, which is never invented.
 */
/**
 * What kind of thing went wrong. A MINOR of the package may add a value, so a `switch` over an
 * `ErrorKind` needs a default case.
 */
export type ErrorKind = "invalid" | "unauthenticated" | "forbidden" | "not_found" | "conflict" | "rate_limited" | "unsupported" | "not_configured" | "dependency_failed" | "outcome_unknown" | "partly_done" | "unavailable" | "internal";
/** What `toJSON` gives: what may be shown, and nothing else. */
type PublicError = {
    kind: ErrorKind;
    code: string;
    message: string;
    fields?: readonly string[];
    retryAfterSeconds?: number;
};
/**
 * The error of an application. The failure of another system becomes one of these, with the
 * original in `cause`, which goes to the log and never to the answer.
 */
export declare class AppError extends Error {
    #private;
    /** What kind of thing went wrong. The web adapter turns it into a status. */
    readonly kind: ErrorKind;
    /** Stable, in `snake_case`, and read by a script. */
    readonly code: string;
    /**
     * Declared and never defined as a field, so that a `fields` that was not given is absent from
     * the error, and not a key holding `undefined`.
     */
    readonly fields?: readonly string[];
    /** The same, for `retryAfterSeconds`. */
    readonly retryAfterSeconds?: number;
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
    });
    /** Goes to the log, never to an answer. */
    get cause(): unknown;
    /**
     * What may be shown. The `cause` and the `stack` never leave by here, so an error written
     * as JSON carries nothing of the inside of the service. A structured clone does not go
     * through here at all: it carries the message and the stack, and no cause.
     */
    toJSON(): PublicError;
}
/**
 * Whether a value is an error of ours. It reads the mark, not `instanceof`, because an
 * application may load two copies of the package. It fails closed: without the mark, a `code`
 * and a `kind`, the answer is `false`.
 */
export declare function isAppError(value: unknown): value is Error & {
    kind: ErrorKind;
    code: string;
};
/**
 * How an operation ended. A time limit that was reached, or an answer that did not arrive, is
 * `unknown` when the effect may have happened, and `failed` when it certainly did not. A MINOR
 * of the package may add a value, so a `switch` over an `Outcome` needs a default case.
 */
export type Outcome = "done" | "partly_done" | "refused" | "failed" | "cancelled" | "accepted" | "unknown";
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
    warnings: readonly {
        code: string;
        message: string;
    }[];
    /** The main one first, then the one of the cleanup. */
    errors: readonly {
        code: string;
        message: string;
    }[];
}
export {};
//# sourceMappingURL=errors.d.ts.map