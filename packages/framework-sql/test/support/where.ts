/**
 * Where the Postgres of the tests is, and where the proxy in front of it listens.
 *
 * `vitest.config.ts` writes the Hyperdrive bindings of the Workers project, and it is
 * read before any test or setup runs, so these addresses cannot be learned later: they
 * are said here once, and both sides read them from here.
 */

/** The database itself. `middag-io/middag-js-framework#13` names the port, and CI uses it. */
export const DATABASE = process.env["TEST_POSTGRES_URL"];

/**
 * The proxy that reads the wire and breaks the connection when a test asks.
 *
 * A port that another program already holds is a failure and not a skip: a test that
 * quietly talked to somebody else's database would be worse than one that did not run.
 */
export const PROXY_PORT = 55471;

/** Where that proxy answers over HTTP, which is how a test in a Worker reaches it. */
export const CONTROL_PORT = 55472;

export const CONTROL = `http://127.0.0.1:${CONTROL_PORT}`;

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
 * What a test in the Workers runtime is told, because `process.env` of the host is not
 * there to be read: whether there is a database at all.
 */
export function saidToTheWorker(): Record<string, boolean> {
  return { HAS_DATABASE: DATABASE !== undefined };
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
