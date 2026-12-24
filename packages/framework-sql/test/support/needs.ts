/**
 * What a test file needs before it can run, and what to do when it is not there.
 *
 * The suite of this package runs on real databases and never on doubles: what it
 * proves is the behaviour of the database itself. A machine without one must still be
 * able to run `npm run check`, and must be told by name what did not run. CI is the
 * other way round: there the job gives the address, so a missing one is the workflow
 * out of step with the tests, and the run fails.
 *
 * **Which run, though.** Not every job runs the whole suite: the one that tries the
 * older Hono runs `packages/framework-hono` alone, and has no database because it
 * needs none. So the failure belongs to the file that needs the address and not to the
 * setup of the run, which cannot know what was asked of it. `verdictOn` is what each
 * such file asks, and `tellWhatIsMissing` only says what will not run.
 *
 * A front that adds a database of its own adds a row to `NEEDS` and reads the flag it
 * names. Nothing else changes.
 */

export interface Needs {
  /** The variable of the environment that carries the address. */
  readonly variable: string;
  /** What the Workers runtime is told, because `process.env` of the host is not there. */
  readonly says: string;
  /** The files that have nothing to run without that address. */
  readonly files: readonly string[];
}

export const NEEDS: readonly Needs[] = [
  {
    variable: "TEST_POSTGRES_URL",
    says: "HAS_DATABASE",
    files: [
      "packages/framework-sql/test/worker.workers.test.ts",
      "packages/framework-sql/test/migrations.node.test.ts",
      "packages/framework-sql/test/pool.node.test.ts",
      "packages/framework-sql/test/tables.node.test.ts",
      "packages/framework-sql/test/cli.node.test.ts",
      "packages/framework-sql/test/runner-failures.node.test.ts",
      "packages/framework-sql/test/protection.node.test.ts",
      "packages/framework-sql/test/protect.node.test.ts",
      "packages/framework-sql/test/start.node.test.ts",
      "packages/framework-sql/test/customer-in-the-transaction.node.test.ts",
      "packages/framework-sql/test/the-barrier-suite.node.test.ts",
      "packages/framework-sql/test/client.node.test.ts",
      "packages/framework-sql/test/customers.node.test.ts",
      "packages/framework-sql/test/users.node.test.ts",
      "packages/framework-sql/test/db-users.node.test.ts",
      "packages/framework-sql/test/access.node.test.ts",
      "packages/framework-sql/test/internal.node.test.ts",
      "packages/framework-sql/test/one-user.node.test.ts",
      "packages/framework-sql/test/from-node.node.test.ts",
    ],
  },
];

/** The address that variable carries, or nothing. An empty one is nothing. */
export function addressOf(variable: string): string | undefined {
  const said = process.env[variable];
  return said === undefined || said === "" ? undefined : said;
}

/** The rows whose address is not there. */
export function missing(needs: readonly Needs[] = NEEDS): readonly Needs[] {
  return needs.filter((one) => addressOf(one.variable) === undefined);
}

/** What is missing, said by the name of each file that will not run. */
export function noticeOf(gone: readonly Needs[]): string | undefined {
  if (gone.length === 0) return undefined;
  const named = gone.map((one) => one.variable).join(", ");
  const files = gone.flatMap((one) => one.files);
  return `no ${named}, so these are skipped: ${files.join(", ")}`;
}

/** Says what will not run, once, before the tests. Says nothing in CI, where it fails. */
export function tellWhatIsMissing(needs: readonly Needs[] = NEEDS): void {
  const notice = noticeOf(missing(needs));
  if (notice === undefined) return;
  // And that the floor of the coverage went with them, so the number that follows is not
  // read as the one the design asks for.
  process.stdout.write(`\n${notice}\n  the floor of the coverage does not apply here\n`);
}

/**
 * What a file that needs an address does when it is not there: skip it, or, in CI,
 * fail. It is asked by the file itself, because only the file knows it was collected:
 * a job that runs another package and has no database is not a job that is wrong.
 */
export function verdictOn(hasAddress: boolean, inCI: boolean): "run" | "skip" | "fail" {
  if (hasAddress) return "run";
  return inCI ? "fail" : "skip";
}

/** Why a run in CI with no address is a failure, for the file that says it. */
export function whyItFailed(variable: string): string {
  return (
    `${variable} is not set. In CI the database of the job gives the address, so this ` +
    "is the workflow out of step with the tests, never a reason to skip them."
  );
}

/**
 * What a test in the Workers runtime is told: for each row, whether its address is
 * there. `process.env` of the host is not read inside a Worker.
 */
export function saidToTheWorker(needs: readonly Needs[] = NEEDS): Record<string, boolean> {
  return {
    ...Object.fromEntries(needs.map((one) => [one.says, addressOf(one.variable) !== undefined])),
    // Whether this is CI, which decides between skipping a file and failing on it.
    IN_CI: process.env["CI"] === "true",
  };
}

/** The floor the coverage is held to, and why it is that one. */
export interface Floor {
  readonly percent: number;
  readonly why: string;
}

/**
 * The floor of the coverage, which is a promise about **what ran**.
 *
 * With every address there, the whole suite runs and the floor is **100%** of the source of
 * every package. It is 100 and not a number below it because a floor below what the suite
 * actually reaches is room for coverage to fall without anybody being told: the run would
 * stay green while a branch nobody runs appeared, and the first time it mattered would be
 * in production. A line that no test reaches is a line to test, to delete, or to name in
 * the pull request as one no test can reach, and that is three answers rather than a
 * number to meet.
 *
 * With one address missing, whole files of tests are skipped, and the code they
 * are the only cover for counts as uncovered — `framework-sql` alone takes the number from
 * 99% to 88%. Holding the same floor there would turn `npm run check` red on any machine
 * without a database, for a reason that is not a fault, and the first thing anybody would
 * do about it is stop trusting the number.
 *
 * It is not a hole, because the floor that matters is the one in CI, and in CI the address
 * is always there: a job that gives no address fails at `verdictOn`, before any of this.
 * The run that relaxes the floor is the one that already said, by name, which files it did
 * not run.
 */
export function coverageFloor(needs: readonly Needs[] = NEEDS): Floor {
  const gone = missing(needs);
  if (gone.length === 0) return { percent: 100, why: "every address is there" };
  return {
    percent: 0,
    why: `no ${gone.map((one) => one.variable).join(", ")}, so whole files did not run`,
  };
}
