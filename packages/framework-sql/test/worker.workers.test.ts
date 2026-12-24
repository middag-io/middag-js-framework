/**
 * Postgres from a Worker, through Hyperdrive, in the runtime itself.
 *
 * Every request here is a real request of the Workers runtime, by `SELF.fetch`, and not
 * a call of a function: what this file is about — a connection that belongs to one
 * request and to no other — only exists between requests.
 *
 * It does not prove the pool, the cache, the network or the time: the local runtime has
 * no cache by design, and what a real Hyperdrive does is
 * `middag-io/middag-js-framework#27`.
 *
 * The harness itself is proved here too, in the same file and not beside it: the proxy
 * counts the connections of whoever passes through it, and two files asking it at the
 * same time would each read the other's.
 *
 * **The socket is given to `pg` and not left for it to find.** Under the loader of the
 * test plugin, the `require("pg-cloudflare")` inside `pg` resolves to the empty file of
 * that package instead of to the one the `workerd` condition names, and `new Client()`
 * throws `CloudflareSocket is not a constructor`. Measured; `resolve.conditions`,
 * `ssr.resolve.conditions`, `ssr.resolve.externalConditions` and an alias change
 * nothing. The client of the package will do the same, by a decision of its own:
 * `pg-cloudflare` becomes a dependency of `@middag-io/framework-sql`, at the range `pg`
 * itself asks for, and the import lives in the branch that runs in a Worker. That lands
 * with the Postgres client, in `middag-io/middag-js-framework#13`.
 */
import { SELF, env } from "cloudflare:test";
import { Client } from "pg";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { verdictOn, whyItFailed } from "./support/needs.js";

import type { Fault } from "./support/proxy.js";
import type { Finding } from "./support/session.js";
import type { Sent } from "./support/wire.js";
import { theThreeUsers } from "./support/users.js";

const said = env as unknown as {
  HAS_DATABASE?: boolean;
  IN_CI?: boolean;
  CONTROL: string;
  DB: { connectionString: string };
  DB_STRAIGHT: { connectionString: string };
  DB_FRAMEWORK: { connectionString: string };
  DB_ACROSS: { connectionString: string };
};
const bindings = said as unknown as Record<string, { connectionString: string }>;

// The proxy answers on a port of this checkout, which the config worked out and said.
const CONTROL = said.CONTROL;
const verdict = verdictOn(said.HAS_DATABASE === true, said.IN_CI === true);

test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

test("this is the Workers runtime, and the store measures it rather than being told", async () => {
  const { inWorker } = await import("../src/worker.js");
  expect(inWorker()).toBe(true);
});

// The socket of the runtime, taken by an import of its own. Its package says what it
// exports only under the `workerd` condition, which the types of this repository do not
// read, so the shape is said here.
const { CloudflareSocket } = (await import("pg-cloudflare")) as unknown as {
  CloudflareSocket: new (ssl: boolean) => never;
};

interface Counted {
  readonly counted: { readonly opened: number; readonly closed: number };
  readonly statements: readonly Sent[];
  readonly findings: readonly Finding[];
}

async function seen(): Promise<Counted> {
  return (await (await fetch(`${CONTROL}/seen`)).json()) as Counted;
}

async function forget(): Promise<void> {
  await fetch(`${CONTROL}/forget`, { method: "POST" });
}

async function breakOn(fault: Fault): Promise<void> {
  await fetch(`${CONTROL}/break`, { method: "POST", body: JSON.stringify(fault) });
}

/**
 * Waits for the proxy to have seen every connection close.
 *
 * A request answers before its socket has finished closing, and the count is of the
 * socket. Reading it the moment the answer arrives would read a number that is still
 * moving, which is a test that fails one run in ten and teaches nobody anything.
 */
async function settled(opened: number, msAtMost = 2000): Promise<Counted["counted"]> {
  const by = Date.now() + msAtMost;
  let counted = (await seen()).counted;
  while ((counted.opened !== opened || counted.closed !== opened) && Date.now() < by) {
    await new Promise((ok) => setTimeout(ok, 10));
    counted = (await seen()).counted;
  }
  return counted;
}

async function ask(path: string): Promise<Record<string, unknown>> {
  const answer = await SELF.fetch(`http://worker.test${path}`);
  return (await answer.json()) as Record<string, unknown>;
}

/** A connection of the test itself, beside the Worker, to set the rows up and read them. */
async function straight(): Promise<Client> {
  const client = new Client({
    connectionString: said.DB_STRAIGHT.connectionString,
    stream: () => new CloudflareSocket(false),
  });
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

async function onTheSide<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = await straight();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

describe.skipIf(verdict !== "run")("from a Worker, through Hyperdrive", () => {
  // The table is made by `global-setup.ts`, with the framework applied and the grants of
  // #18 given: a `create table` here would hand the store a table with no policy and no
  // grant, and the start would refuse the database before a single case ran.
  beforeAll(async () => {
    // One request, so that the store of the Worker is made and the check at the start has
    // run before any case counts anything. The start reads the catalogue as each user, on
    // one connection each, and those are connections of the store like any other: counted
    // inside a case they would be a number nobody could read.
    await ask("/health");
  });

  beforeEach(async () => {
    await forget();
    await onTheSide(async (client) => client.query("truncate note_of_worker"));
  });

  test("two requests in a row both answer, each with a connection of its own", async () => {
    expect(await ask("/one")).toMatchObject({ rows: 0 });
    expect(await ask("/one")).toMatchObject({ rows: 0 });
    expect(await settled(2)).toEqual({ opened: 2, closed: 2 });
  });

  test("the store is made once, however many requests use it", async () => {
    const first = await ask("/one");
    const second = await ask("/one");
    expect(first["stores"]).toBe(1);
    expect(second["stores"]).toBe(1);
  });

  // The test that proves the test. A connection kept between two requests is the thing
  // a Worker may not do, and if this passed in both shapes it would be measuring
  // nothing at all.
  test("with the connection kept between them, the second request does not answer", async () => {
    expect(await ask("/one?keep=yes")).toMatchObject({ rows: 0 });
    const second: Record<string, unknown> = await SELF.fetch(
      "http://worker.test/one?keep=yes",
    ).then(
      async (answer: Response) => (await answer.json()) as Record<string, unknown>,
      (error: unknown) => ({ died: String(error) }),
    );
    expect(second["rows"]).toBeUndefined();
    expect(String(second["died"] ?? second["failed"])).toMatch(/hung|different request|cancel/i);
  });

  test("two queries at the same time in one context share one connection", async () => {
    const answered = await ask("/both");
    expect(answered["stores"]).toBe(1);
    expect(await settled(1)).toEqual({ opened: 1, closed: 1 });
  });

  test("forty requests at the same time open forty connections and close all of them", async () => {
    const all = await Promise.all(Array.from({ length: 40 }, async () => ask("/one")));
    expect(all.every((one) => one["rows"] === 0)).toBe(true);
    expect(await settled(40)).toEqual({ opened: 40, closed: 40 });

    const left = await onTheSide(async (client) =>
      client.query(
        "select count(*)::int as open from pg_stat_activity " +
          "where datname = current_database() and application_name = '' and state is not null " +
          "and pid <> pg_backend_pid()",
      ),
    );
    expect((left.rows[0] as { open: number }).open).toBeLessThan(40);
  });

  test("a call with no context opens a connection and closes it before it answers", async () => {
    expect(await ask("/no-context")).toMatchObject({ rows: 0 });
    expect(await settled(1)).toEqual({ opened: 1, closed: 1 });
  });

  test("the check at the start passes, and leaves nothing open", async () => {
    expect(await ask("/health")).toMatchObject({ status: "passed" });
    expect(await settled(1)).toEqual({ opened: 1, closed: 1 });
  });

  test("a route that fails leaves nothing half written, and closes the connection", async () => {
    expect(await ask("/fails")).toMatchObject({ failed: true });
    const rows = await onTheSide(async (client) => client.query("select * from note_of_worker"));
    expect(rows.rows).toEqual([]);
    expect(await settled(1)).toEqual({ opened: 1, closed: 1 });
  });

  test("the outer client inside a transaction waits for itself, and writes nothing", async () => {
    // The transaction began first, so its limit ends first. When it is undone by that
    // limit, the query that was waiting does not run: otherwise it would write alone,
    // after everything else was undone.
    const answered = await ask("/outer-in-transaction?timeoutMs=1200");
    expect(answered["outcome"]).toMatchObject({ code: "database_timeout" });
    expect(answered["inside"]).toMatchObject({ code: "transaction_open" });

    const rows = await onTheSide(async (client) =>
      client.query("select id from note_of_worker order by id"),
    );
    expect(rows.rows).toEqual([]);
  });

  test("the store used straight from a test, in this runtime, opens and closes one", async () => {
    // Every other test here drives the Worker of `main` by a real request, which is
    // the only way to have two of them. This one holds the store itself, so that what
    // the Workers runtime does with `openPostgres` is read where it is written and not
    // only through a fixture.
    const { openPostgres } = await import("../src/postgres.js");
    const { createContext, endContext } = await import("@middag-io/framework");
    const { memoryLogger } = await import("@middag-io/framework/testing");

    const store = await openPostgres<{ note_of_worker: { id: string; text: string } }>({
      ...theThreeUsers({
        app: said.DB.connectionString,
        framework: said.DB_FRAMEWORK.connectionString,
        across: said.DB_ACROSS.connectionString,
      }),
      timeoutMs: 2000,
      runtime: "worker",
      withoutCustomer: ["note_of_worker"],
    });
    // The store is open, which means the check at the start has read the catalogue as
    // each of its users, on a connection each. Those are counted like any other, and what
    // this case is about is the one the context opens.
    //
    // **Waited for, and then forgotten.** `openPostgres` has answered, which says the
    // reading is done and not that the two connections are shut: forgetting while one is
    // still closing leaves its close to land on the count of this case, as a connection
    // that closed without ever opening.
    expect(await settled(2)).toEqual({ opened: 2, closed: 2 });
    await forget();

    const context = createContext({ requestId: "straight", origin: "api", log: memoryLogger() });
    const database = store.inContext(context);
    const rows = await database.run(
      database.query.selectFrom("note_of_worker").select("id").limit(1),
    );
    expect(rows).toEqual([]);
    // Still open: the context has not ended, and the next query of it finds this one.
    expect((await seen()).counted).toEqual({ opened: 1, closed: 0 });

    await endContext(context);
    expect(await settled(1)).toEqual({ opened: 1, closed: 1 });
  });

  test("a limit longer than Hyperdrive allows is refused before anything is opened", async () => {
    expect(await ask("/too-long?timeoutMs=60000")).toMatchObject({
      code: "database_timeout_too_long",
      kind: "invalid",
    });
    expect(await settled(0)).toEqual({ opened: 0, closed: 0 });
  });

  test("a limit of exactly the longest allowed is taken", async () => {
    expect(await ask("/too-long?timeoutMs=55000")).toMatchObject({ opened: true });
  });
});

/** A client of the binding, with the socket of the runtime given to it. */
function clientOf(binding: string): { client: Client; emitted: string[] } {
  const client = new Client({
    connectionString: bindings[binding]!.connectionString,
    stream: () => new CloudflareSocket(false),
  });
  const emitted: string[] = [];
  client.on("error", (error: Error) => emitted.push(error.message));
  return { client, emitted };
}

interface Answered {
  readonly said: string;
  readonly name?: string | undefined;
  readonly code?: string | undefined;
}

/** Asks one thing of the database with `pg` itself, beside the store. */
async function askDirect(binding: string, statement: string): Promise<Answered> {
  const { client } = clientOf(binding);
  try {
    await client.connect();
    await client.query(statement);
    return { said: "it answered" };
  } catch (error) {
    const seenError = error as Error & { code?: string };
    return { said: seenError.message, name: seenError.constructor.name, code: seenError.code };
  } finally {
    await client.end().catch(() => undefined);
  }
}

describe.skipIf(verdict !== "run")("the harness, through a Hyperdrive binding", () => {
  beforeEach(async () => {
    await forget();
  });

  test("a query goes through the binding and the proxy reads it", async () => {
    expect(await askDirect("DB", "select 1 as one")).toEqual({ said: "it answered" });
    const after = await seen();
    expect(after.statements.map((one) => one.statement)).toContain("select 1 as one");
    expect(after.counted.opened).toBe(1);
  });

  test("what belongs to a session is seen, and the database still answers it", async () => {
    expect(await askDirect("DB", "set work_mem = '1MB'")).toEqual({ said: "it answered" });
    const after = await seen();
    expect(after.findings.map((one) => one.reason)).toEqual([
      "a setting with no `local` stays on the connection after the request",
    ]);
  });

  test("a connection that falls with a frame of 08006 gives the code to the client", async () => {
    await breakOn({ onStatement: "^select", how: "frame" });
    const answered = await askDirect("DB", "select 1");
    expect(answered.name).toBe("DatabaseError");
    expect(answered.code).toBe("08006");
  });

  test("a connection that is cut gives no code at all", async () => {
    await breakOn({ onStatement: "^select", how: "cut" });
    const answered = await askDirect("DB", "select 1");
    expect(answered.code).toBeUndefined();
    expect(answered.said).toBe("Connection terminated unexpectedly");
  });

  test("the straight binding answers and the proxy sees none of it", async () => {
    expect(await askDirect("DB_STRAIGHT", "select 1")).toEqual({ said: "it answered" });
    expect((await seen()).statements).toEqual([]);
  });

  test("a clean end still leaves one error on the client, and it is not of the database", async () => {
    const { client, emitted } = clientOf("DB_STRAIGHT");
    await client.connect();
    await client.query("select 1");
    expect(emitted).toEqual([]);
    await client.end();
    await new Promise((ok) => setTimeout(ok, 50));
    // It is the socket being closed under a read that was already waiting, and it
    // arrives after `end()` answered. A client with no listener on it ends the process.
    expect(emitted).toEqual(["This socket has been closed."]);
  });
});
