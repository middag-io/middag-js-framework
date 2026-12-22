/** Whether the service can do its work, asked of each part and answered in three words. */

/** How long one check may take before nobody waits for it any more. */
const LIMIT_MS = 5000;

/** What a check answers. `unknown` is for what broke and for what did not answer in time. */
export type HealthStatus = "passed" | "failed" | "unknown";

/** One thing worth asking about: a database, a provider, a queue. */
export interface HealthCheck {
  /** Unique across the whole application. */
  name: string;
  run(signal: AbortSignal): Promise<HealthStatus>;
}

/**
 * A promise that answers `unknown` when the signal says to stop waiting. It is only ever
 * given the signal `runOne` makes a line above, which has not stopped yet.
 */
function whenStopped(signal: AbortSignal): Promise<HealthStatus> {
  return new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve("unknown"), { once: true });
  });
}

/**
 * One check, with its limit. What throws, what answers something else and what does not
 * answer in time are all `unknown`: a doubt is never read as a success.
 */
async function runOne(check: HealthCheck, asked: AbortSignal): Promise<HealthStatus> {
  // A signal that already stopped never fires `abort` again, so asking first is what
  // keeps a caller who has given up from waiting out the whole limit.
  if (asked.aborted) return "unknown";

  const control = new AbortController();
  const stop = () => control.abort();
  const limit = setTimeout(stop, LIMIT_MS);
  asked.addEventListener("abort", stop);
  try {
    const answer = await Promise.race([check.run(control.signal), whenStopped(control.signal)]);
    return answer === "passed" || answer === "failed" ? answer : "unknown";
  } catch {
    return "unknown";
  } finally {
    clearTimeout(limit);
    asked.removeEventListener("abort", stop);
  }
}

/** `passed` only when every one passed, `failed` when one failed, and `unknown` otherwise. */
function wholeOf(answers: readonly HealthStatus[]): HealthStatus {
  if (answers.includes("failed")) return "failed";
  if (answers.includes("unknown")) return "unknown";
  return "passed";
}

/** Runs every check together, each with its own limit, and says what the whole is. */
export async function runHealth(
  checks: readonly HealthCheck[],
  signal: AbortSignal,
): Promise<{ status: HealthStatus; checks: Readonly<Record<string, HealthStatus>> }> {
  // Seeded in the order of the list, and with the answer a doubt deserves, so that the
  // record reads the same whatever order the checks happen to finish in.
  const each: Record<string, HealthStatus> = {};
  for (const check of checks) each[check.name] = "unknown";
  await Promise.all(
    checks.map(async (check) => {
      each[check.name] = await runOne(check, signal);
    }),
  );
  return Object.freeze({ status: wholeOf(Object.values(each)), checks: Object.freeze(each) });
}
