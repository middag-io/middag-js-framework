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

import {
  THE_DEFINER_FUNCTIONS,
  THE_POLICIES,
  THE_REFERENCES,
  THE_RELATIONS,
  whatIsWrongWithTheDatabase,
} from "./protection.js";
import type { Accepted, DefinerFunction, Policy, Reference, Relation } from "./protection.js";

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

/**
 * What the suite of the second barrier is given.
 *
 * It takes a way to ask and not a client, so that the same suite runs where there is a
 * driver and where there is only a binding: `middag-io/middag-js-framework#27` points it
 * at a real Hyperdrive, and `packages/framework-sql/test` points it at a Postgres beside
 * it. A suite that named a driver would be a suite only one of them could run.
 */
export interface TheBarrierNeeds {
  /** Asks one statement and answers its rows. */
  readonly ask: <Row>(sql: string) => Promise<readonly Row[]>;
  /** What the project said it knows about: its tables with no customer, and its functions. */
  readonly accepted: Accepted;
}

/** The rules of the second barrier, each one a case, in the order they are worth reading. */
const RULES = [
  ["row-level security is on for every table of a customer", "table_unprotected"],
  ["no table is owned by this user without forcing its policies", "database_user_unsafe"],
  ["no policy of this table is one this framework did not write", "policy_unknown"],
  ["every key between two customers' tables carries the customer", "reference_without_customer"],
  ["no function runs as its owner without the project having read it", "function_unprotected"],
] as const;

/**
 * Whether this database holds the second barrier.
 *
 * It reads the catalogue and answers one case for each rule, naming what broke it. It
 * **changes nothing**, so it is safe against a database that is serving, which is the point
 * of it: the question "is the barrier still there" is worth asking of production and not
 * only of a database a test made a moment ago.
 */
export const theSecondBarrier: Suite<TheBarrierNeeds> = async (needs) => {
  const read = await looking("the catalogue can be read", async () => {
    await needs.ask<Relation>(THE_RELATIONS);
    return "read";
  });
  if (!read.held) return [read];

  const found = {
    relations: await needs.ask<Relation>(THE_RELATIONS),
    policies: await needs.ask<Policy>(THE_POLICIES),
    references: await needs.ask<Reference>(THE_REFERENCES),
    functions: await needs.ask<DefinerFunction>(THE_DEFINER_FUNCTIONS),
  };
  const findings = whatIsWrongWithTheDatabase(found, needs.accepted);

  return [
    read,
    ...RULES.map(([name, code]) => {
      const broke = findings.filter((one) => one.code === code);
      return checked(
        name,
        broke.length === 0,
        broke.length === 0
          ? "nothing broke it"
          : broke.map((one) => `${one.says}: ${one.names.join(", ")}`).join("; "),
      );
    }),
  ];
};
