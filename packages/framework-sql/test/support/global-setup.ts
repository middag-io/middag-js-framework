/**
 * Starts the proxy in front of Postgres, once, before any test runs.
 *
 * A test in the Workers runtime cannot open a socket of the host, and the Hyperdrive
 * binding it uses is written in `vitest.config.ts`, which is read before this. So the
 * proxy listens on the ports of `where.ts`, and the tests reach it there.
 *
 * With no `TEST_POSTGRES_URL` nothing is started: the tests that need a database say by
 * name that they were skipped.
 */
import { watchPostgres } from "./proxy.js";
import type { Watching } from "./proxy.js";
import { CONTROL_PORT, DATABASE, PROXY_PORT } from "./where.js";

let watching: Watching | undefined;

/** The files that have nothing to run without a database. */
const needDatabase = ["packages/framework-sql/test/worker-proxy.workers.test.ts"];

export async function setup(): Promise<void> {
  if (DATABASE === undefined) {
    // In CI the address is given by the job, so a missing one is a mistake of the
    // workflow and not a machine without a database.
    if (process.env["CI"] === "true") {
      throw new Error(
        "TEST_POSTGRES_URL is not set. In CI the Postgres of the job gives it, so this " +
          "is the workflow out of step with the tests, never a reason to skip them.",
      );
    }
    process.stdout.write(
      `\nno TEST_POSTGRES_URL, so these are skipped: ${needDatabase.join(", ")}\n`,
    );
    return;
  }
  watching = await watchPostgres({
    to: DATABASE,
    port: PROXY_PORT,
    controlPort: CONTROL_PORT,
  });
}

export async function teardown(): Promise<void> {
  await watching?.close();
  watching = undefined;
}
