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
      "packages/framework-sql/test/worker-proxy.workers.test.ts",
      "packages/framework-sql/test/migrations.node.test.ts",
      "packages/framework-sql/test/pool.node.test.ts",
      "packages/framework-sql/test/tables.node.test.ts",
      "packages/framework-sql/test/cli.node.test.ts",
      "packages/framework-sql/test/client.node.test.ts",
      "packages/framework-sql/test/users.node.test.ts",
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
  process.stdout.write(`\n${notice}\n`);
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
