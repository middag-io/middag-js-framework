import type { Logger } from "./log.js";
import type { Clock, Ids } from "./runtime.js";
export { VERSION } from "./index.js";
/** A clock that stays where it was put, until a test moves it. */
export declare function fixedClock(start: string): Clock & {
    advance(ms: number): void;
};
/** Identifiers that a test can read: `prefix-1`, `prefix-2`. */
export declare function countingIds(prefix?: string): Ids;
/**
 * A logger that keeps its lines. It is the real logger with another `write`, so what it
 * hides is exactly what the real one hides, and a test cannot drift from it.
 */
export declare function memoryLogger(): Logger & {
    lines: readonly Record<string, unknown>[];
};
//# sourceMappingURL=testing.d.ts.map