import type { Effect, OperationResult } from "./errors.js";
/**
 * The operation ended. It answers `partly_done` when an effect has the change `failed` or
 * `collided`, so a success is never said of something that did not happen.
 */
export declare function done<T>(data: T, effects?: readonly Effect[]): OperationResult<T>;
/** The operation was refused, before any effect: a rule, a permission, an input. */
export declare function refused<T = never>(error: unknown): OperationResult<T>;
/** The operation failed, and the effect certainly did not happen. */
export declare function failed<T = never>(error: unknown, effects?: readonly Effect[]): OperationResult<T>;
/** The answer did not arrive, and the effect may have happened. It never becomes a failure alone. */
export declare function unknown<T = never>(error: unknown, effects?: readonly Effect[]): OperationResult<T>;
/**
 * Runs `cleanup` and answers the result. A cleanup that fails never leaves by here: `done`
 * becomes `partly_done`, every other outcome stays as it was, and the error of the cleanup
 * enters `errors` after the main one.
 */
export declare function withCleanup<T>(result: OperationResult<T>, cleanup: () => void | Promise<void>): Promise<OperationResult<T>>;
//# sourceMappingURL=results.d.ts.map