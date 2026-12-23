/**
 * The suite of the second barrier, which the package publishes.
 *
 * What is proved here is the suite itself: that it answers, that it answers **false** when
 * the barrier is not there, and that it names which rule broke. A suite is the one piece of
 * a test that nothing else tests, and one that answered the same whatever it was pointed at
 * would be worse than none.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import pg from "pg";
import { fileURLToPath } from "node:url";
import { allHeld, theSecondBarrier, whatFailed } from "../src/testing.js";
import type { Seen } from "../src/testing.js";
import { readMigrations } from "../src/program/migrations.js";
import { migrate } from "../src/program/runner.js";
import { folderOf, freshDatabase } from "./support/postgres.js";
import { addressOf, verdictOn, whyItFailed } from "./support/needs.js";

const SLOW = 60_000;
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });

const FRAMEWORK = fileURLToPath(new URL("../migrations/postgres", import.meta.url));
const USERS = {
  mode: "apart",
  app: "suite_app",
  framework: "suite_fw",
  across: "suite_across",
} as const;

const address = addressOf("TEST_POSTGRES_URL");
const verdict = verdictOn(address !== undefined, process.env["CI"] === "true");

test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

const dropped: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(dropped.splice(0).map((drop) => drop()));
});

/** Runs the suite against a database built from these migrations of a project. */
async function sawOn(
  project: Record<string, string>,
  accepted = {
    withoutCustomer: [] as readonly string[],
    definerFunctions: [] as readonly string[],
  },
): Promise<Seen> {
  const made = await freshDatabase();
  dropped.push(made.drop);
  const client = new pg.Client({ connectionString: made.url });
  await client.connect();
  try {
    for (const role of [USERS.app, USERS.framework, USERS.across]) {
      await client
        .query(`create role ${role} login password 'x' nobypassrls`)
        .catch(() => undefined);
    }
    await migrate({
      url: made.url,
      environment: "test",
      framework: readMigrations(FRAMEWORK, "framework"),
      project: readMigrations(folderOf(project), "project"),
      waitSeconds: 10,
      plan: false,
      users: USERS,
    });
    // The way in that the suite is given: a statement and its rows, and no driver of ours.
    return await theSecondBarrier({
      ask: async <Row>(sql: string) => (await client.query(sql)).rows as readonly Row[],
      accepted,
    });
  } finally {
    await client.end();
  }
}

/**
 * The one rule that does not hold on any database today, and the reason.
 *
 * `framework_customer_access` has no policy until `framework_internal` of
 * `middag-io/middag-js-framework#18` lands, and it cannot be waved through by naming it:
 * it **has** a `customer_ref`, so a project that listed it as having no customer would
 * break a different rule instead. That is the design — #19 says a service over a table
 * with no policy is one this refuses to start — so it is written here as the baseline and
 * not worked around. When #18 lands this list is empty, and these tests say so.
 */
const TODAY: readonly string[] = ["row-level security is on for every table of a customer"];

const PROTECTED = {
  "0001_invoice.sql":
    "create table invoice (customer_ref text not null, id text not null, primary key (customer_ref, id));\n" +
    "select framework_protect('invoice');",
};

describe.skipIf(verdict !== "run")("the suite the package publishes", () => {
  test("says what it looked at, and never answers an empty list", async () => {
    const seen = await sawOn(PROTECTED);

    expect(seen.length).toBeGreaterThan(1);
    expect(whatFailed(seen).map((one) => one.name)).toEqual(TODAY);
    // Every case says something, so a failure is one somebody can act on without running
    // it again.
    expect(seen.filter((one) => one.says === "")).toEqual([]);
  });

  test("a table with no policy breaks the rule it belongs to, and says which table", async () => {
    const seen = await sawOn({
      ...PROTECTED,
      "0002_forgotten.sql":
        "create table forgotten (customer_ref text not null, id text not null);",
    });

    expect(allHeld(seen)).toBe(false);
    const failed = whatFailed(seen);
    expect(failed.map((one) => one.name)).toEqual(TODAY);
    // Named, and beside the one that was already there: a rule that broke says every
    // thing that broke it, and not the first.
    expect(failed[0]?.says).toContain("public.forgotten");
    expect(failed[0]?.says).toContain("public.framework_customer_access");
  });

  test("a second policy breaks its own rule and not the others", async () => {
    const seen = await sawOn({
      ...PROTECTED,
      "0002_open.sql": "create policy also_everyone on invoice using (true);",
    });

    expect(whatFailed(seen).map((one) => one.name)).toEqual([
      ...TODAY,
      "no policy of this table is one this framework did not write",
    ]);
  });

  test("a database it cannot read is one failed case, not a suite that ended", async () => {
    // A suite that threw would leave the rules after this one unknown rather than unheld,
    // which reads the same in a summary and is not the same at all.
    const seen = await theSecondBarrier({
      ask: () => Promise.reject(new Error("the database went away")),
      accepted: { withoutCustomer: [], definerFunctions: [] },
    });

    expect(seen).toHaveLength(1);
    expect(allHeld(seen)).toBe(false);
    expect(seen[0]?.says).toContain("the database went away");
  });
});
