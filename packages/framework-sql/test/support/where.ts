/**
 * Where the Postgres of the tests is, and where the proxy in front of it listens.
 *
 * `vitest.config.ts` writes the Hyperdrive bindings of the Workers project, and it is
 * read before any test or setup runs, so these addresses cannot be learned later: they
 * are said here once, and both sides read them from here.
 *
 * Whether there is a database at all, and what to do when there is not, is of
 * `needs.ts`: that part serves every front of this package and not Hyperdrive alone.
 */
import { addressOf } from "./needs.js";

/** The database itself. `middag-io/middag-js-framework#13` names the port, and CI uses it. */
export const DATABASE = addressOf("TEST_POSTGRES_URL");

/**
 * Five ports of this checkout's own, worked out from where it is.
 *
 * A port that another program already holds is a failure and not a skip: a test that
 * quietly talked to somebody else's database would be worse than one that did not run.
 * But two checkouts of this repository on one machine — a worktree for each piece of
 * work — run their suites at the same time, and a number written here by hand makes
 * each of them fail the other, which is a failure with no fault in it.
 *
 * So the numbers come from the folder the run was started in: the same five every time
 * for one checkout, and different ones for the next. `TEST_PORT_BASE` says them
 * outright, for a machine where something else already holds that range.
 */
function baseFrom(where: string): number {
  let hash = 0;
  for (const letter of where) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
  // 40000 to 44995, five apart: above what a database or a tool of this repository
  // uses, and below the range a system hands out by itself.
  return 40_000 + (hash % 1000) * 5;
}

export const PORT_BASE = Number(process.env["TEST_PORT_BASE"] ?? baseFrom(process.cwd()));

/** The proxy that reads the wire and breaks the connection when a test asks. */
export const PROXY_PORT = PORT_BASE;

/** Where that proxy answers over HTTP, which is how a test in a Worker reaches it. */
export const CONTROL_PORT = PORT_BASE + 1;

export const CONTROL = `http://127.0.0.1:${CONTROL_PORT}`;

/**
 * The three the tests of the proxy itself need: one to listen on, one to answer on,
 * and one for the server that stands in for a database.
 */
export const OWN_PORTS = {
  proxy: PORT_BASE + 2,
  control: PORT_BASE + 3,
  far: PORT_BASE + 4,
} as const;

/**
 * The address of a binding when there is no database to point it at. Miniflare reads
 * the bindings whether or not the tests that use them run, so it is given something
 * that parses and goes nowhere.
 */
export const NOWHERE = "postgres://nobody:nothing@127.0.0.1:1/none";

/** The same address, reached through the proxy instead of straight. */
export function throughProxy(url: string, port: number = PROXY_PORT): string {
  const was = new URL(url);
  was.hostname = "127.0.0.1";
  was.port = String(port);
  return was.toString();
}

/**
 * What a test in the Workers runtime is told about the proxy. It cannot work the port
 * out for itself: `process.cwd()` is of the host, and the host is where the proxy is.
 */
export function controlForTheWorker(): Record<string, string> {
  return { CONTROL };
}

/**
 * What the Workers project binds. `DB` passes through the proxy, so a test can read
 * what the client sent and break the connection; `DB_STRAIGHT` goes to the database
 * itself, for what must not be watched.
 */
export function hyperdrives(): Record<string, string> {
  const database = DATABASE;
  if (database === undefined) return { DB: NOWHERE, DB_STRAIGHT: NOWHERE };
  return { DB: throughProxy(database), DB_STRAIGHT: database };
}
