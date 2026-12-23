/**
 * The suite of the second barrier, which this package publishes.
 *
 * It is here and not in `testing.ts` for the reason the suite of the filter is in a file of
 * its own: `testing.ts` is the entry, and an entry that also held the suites would grow one
 * file that everything in it has to be read through.
 */
import { checked, looking } from "./testing.js";
import type { Suite } from "./testing.js";
import {
  THE_DEFINER_FUNCTIONS,
  THE_POLICIES,
  THE_REFERENCES,
  THE_RELATIONS,
  whatIsWrongWithTheDatabase,
} from "./protection.js";
import type { Accepted, DefinerFunction, Policy, Reference, Relation } from "./protection.js";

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
