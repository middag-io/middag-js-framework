/**
 * What a test file needs before it can run, and what to do when it is not there.
 *
 * The suite of this package runs on real databases and never on doubles: what it
 * proves is the behaviour of the database itself. A machine without one must still be
 * able to run `npm run check`, and must be told by name what did not run. CI is the
 * other way round: there the job gives the address, so a missing one is the workflow
 * out of step with the tests, and the run fails.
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
    files: ["packages/framework-sql/test/worker-proxy.workers.test.ts"],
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

/**
 * What to do about what is missing: in CI, the words to fail with; elsewhere, the
 * words to say. Nothing missing is nothing either way.
 */
export function noticeOf(
  gone: readonly Needs[],
  inCI: boolean,
): { readonly fail: string } | { readonly say: string } | undefined {
  if (gone.length === 0) return undefined;
  const named = gone.map((one) => one.variable).join(", ");
  if (inCI) {
    return {
      fail:
        `${named} is not set. In CI the databases of the job give the addresses, so this ` +
        "is the workflow out of step with the tests, never a reason to skip them.",
    };
  }
  const files = gone.flatMap((one) => one.files);
  return { say: `no ${named}, so these are skipped: ${files.join(", ")}` };
}

/** Says it or throws it, once, before the tests run. */
export function tellWhatIsMissing(needs: readonly Needs[] = NEEDS): void {
  const notice = noticeOf(missing(needs), process.env["CI"] === "true");
  if (notice === undefined) return;
  if ("fail" in notice) throw new Error(notice.fail);
  process.stdout.write(`\n${notice.say}\n`);
}

/**
 * What a test in the Workers runtime is told: for each row, whether its address is
 * there. `process.env` of the host is not read inside a Worker.
 */
export function saidToTheWorker(needs: readonly Needs[] = NEEDS): Record<string, boolean> {
  return Object.fromEntries(needs.map((one) => [one.says, addressOf(one.variable) !== undefined]));
}
