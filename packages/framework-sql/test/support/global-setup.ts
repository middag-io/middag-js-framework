/**
 * Starts the proxy in front of Postgres, once, before any test runs.
 *
 * A test in the Workers runtime cannot open a socket of the host, and the Hyperdrive
 * binding it uses is written in `vitest.config.ts`, which is read before this. So the
 * proxy listens on the ports of `where.ts`, and the tests reach it there.
 *
 * What is missing is said by `needs.ts`, for every address this package needs and not
 * for Postgres alone. Failing on it in CI is of the file that needs it: this runs for
 * every job, and a job that runs another package alone has no database and is right.
 */
import { tellWhatIsMissing } from "./needs.js";
import { watchPostgres } from "./proxy.js";
import type { Watching } from "./proxy.js";
import { CONTROL_PORT, DATABASE, PROXY_PORT } from "./where.js";

let watching: Watching | undefined;

export async function setup(): Promise<void> {
  tellWhatIsMissing();
  if (DATABASE === undefined) return;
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
