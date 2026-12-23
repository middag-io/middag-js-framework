/**
 * The suites of this package, as code the package publishes.
 *
 * `middag-io/middag-js-framework#27` has a Worker install the packed packages and run the
 * suites against a real Hyperdrive. What is in `test/` is not published — `files` is
 * `dist`, `migrations`, `src`, `README.md` and `LICENSE` — so a Worker built from the
 * tarball cannot reach a single line of it. A copy carried into the proof would prove the
 * copy, and the drift between the two would be seen by nobody.
 *
 * So a suite is a function here, and `packages/framework-sql/test` calls it, and the Worker
 * of the proof calls the same one. One expression, run in two places. It is also what
 * `docs/explanation/framework/typescript-providers.md` has asked for all along: *every
 * provider passes the same tests, exported in the `testing` entry; an adapter written by
 * somebody else runs them too*.
 *
 * **Nothing here imports a test runner.** A published package cannot depend on one, and the
 * table of `scripts/boundaries.mjs` refuses the import anyway. A suite says what it saw;
 * whoever called it decides what to do about it — `expect` in a test file, a status code in
 * a Worker.
 */

/** One thing a suite looked at, and what it found. */
export interface Checked {
  /** Said in full, because this is read in a list of a hundred and out of order. */
  readonly name: string;
  readonly held: boolean;
  /**
   * What was seen, in words. Written for the case that **fails**: `held: false` with an
   * empty `says` is a failure nobody can act on without running it again.
   */
  readonly says: string;
}

/** What a suite answers: everything it looked at, in the order it looked. */
export type Seen = readonly Checked[];

/**
 * A suite of this package: it is given what it needs, and answers what it saw.
 *
 * It does not throw to say that something did not hold. A suite that throws stops at the
 * first failure, and the next twenty things it would have looked at are then unknown
 * rather than passing — which reads the same in a summary and is not the same at all.
 */
export type Suite<Needs> = (needs: Needs) => Promise<Seen>;

/** One answer, written the same way everywhere. */
export function checked(name: string, held: boolean, says: string): Checked {
  return { name, held, says };
}

/**
 * What a suite answers when the thing it looks at cannot be answered where it is running.
 *
 * It is **not** `held: true`. The two self-checks of
 * `middag-io/middag-js-framework#27` cannot answer locally — there is no query cache in
 * the local runtime, and each context opens its own connection, so a green answer there
 * would be saying the opposite of the truth. Said this way, a run that has to answer them
 * can refuse, and a run that does not can carry on without being lied to.
 */
export function notHere(name: string, why: string): Checked {
  return { name, held: false, says: `not answered here: ${why}` };
}

/** Whether every case of a run held, which is the only question a summary may ask. */
export function allHeld(seen: Seen): boolean {
  return seen.length > 0 && seen.every((one) => one.held);
}

/** What did not hold, by name, for whoever has to act on it. */
export function whatFailed(seen: Seen): readonly Checked[] {
  return seen.filter((one) => !one.held);
}

/**
 * Runs a case and answers what it saw, turning a throw into a failure of that case alone.
 *
 * The suites of this package talk to a database, and a database refuses, times out and goes
 * away. Each of those is one case failing and not the suite ending: the twenty after it
 * still have to be looked at.
 */
export async function looking(name: string, at: () => Promise<string>): Promise<Checked> {
  try {
    return checked(name, true, await at());
  } catch (error) {
    // The message of the error and nothing else: a cause carries the address, and an
    // address carries a password, and this answer is written down and shipped around.
    return checked(name, false, error instanceof Error ? error.message : String(error));
  }
}

// The suites themselves. `middag-io/middag-js-framework#15` is the first of them.
export { theFilterByCustomer, withoutTheFilter, WITHOUT_CUSTOMER } from "./customer-suite.js";
export type { CustomerRef, FilterNeeds, FilterTables, MemoRow } from "./customer-suite.js";

// The second barrier, of `middag-io/middag-js-framework#17`: whether the database behind
// the filter refuses what the filter missed.
export { theSecondBarrier } from "./barrier-suite.js";
export type { TheBarrierNeeds } from "./barrier-suite.js";
