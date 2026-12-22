/**
 * The doubles a test needs, and that nothing else may reach: they are exported by
 * `@middag-io/framework/testing` and never by the package itself.
 */
import { createLogger } from "./log.js";
import type { Logger } from "./log.js";
import type { Clock, Ids } from "./runtime.js";

export { VERSION } from "./index.js";

/** A clock that stays where it was put, until a test moves it. */
export function fixedClock(start: string): Clock & { advance(ms: number): void } {
  let at = new Date(start).getTime();
  return {
    // A new date each time, so that who holds one cannot move the clock.
    now: () => new Date(at),
    advance: (ms: number) => {
      at += ms;
    },
  };
}

/** Identifiers that a test can read: `prefix-1`, `prefix-2`. */
export function countingIds(prefix = "id"): Ids {
  let made = 0;
  return {
    next: () => {
      made += 1;
      return `${prefix}-${made}`;
    },
  };
}

/**
 * A logger that keeps its lines. It is the real logger with another `write`, so what it
 * hides is exactly what the real one hides, and a test cannot drift from it.
 */
export function memoryLogger(): Logger & { lines: readonly Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    debug: true,
    write: (_level, line) => {
      lines.push(JSON.parse(line) as Record<string, unknown>);
    },
  });
  return { log: logger.log, with: logger.with, lines };
}
