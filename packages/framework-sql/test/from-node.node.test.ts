/**
 * The same store, from Node.js, where the differences of the runtime show.
 *
 * Two of them matter to a project: the mistake of using the client of the outside
 * inside a `transaction()` does not wait here, because the pool answers with another
 * connection — and so that query lands **outside** the transaction and survives it
 * being undone. And the limit a Worker may not give is allowed here, because nothing
 * stands between this and the database.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createContext, endContext, isAppError } from "@middag-io/framework";
import { memoryLogger } from "@middag-io/framework/testing";
import { Pool } from "pg";
import { closePools, openPostgres } from "../src/postgres.js";
import { inWorker, LONGEST_MS } from "../src/worker.js";
import { verdictOn, whyItFailed } from "./support/needs.js";
import { DATABASE } from "./support/where.js";
import { credentials, servedDatabase } from "./support/served.js";
import { everyCustomer } from "./support/anybody.js";

const verdict = verdictOn(DATABASE !== undefined, process.env["CI"] === "true");

test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

test("this is not the Workers runtime, and the store is told so by measuring", () => {
  expect(inWorker()).toBe(false);
});

interface Tables {
  note_of_node: { id: string; text: string };
}

/**
 * A table of no customer, and said to be one.
 *
 * `note_of_node` carries no `customer_ref`: what these cases are about is the runtime,
 * the pool and the limit of time, and a customer in each of them would be noise. So it is
 * shared the way a project shares reference data, the write it needs is granted where a
 * reader of the migration can see it, and the store is told the table has no customer —
 * which the start now reads, and refuses a table that has the column anyway.
 */
const NOTE_OF_NODE = {
  "0001_note_of_node.sql":
    "create table note_of_node (id text primary key, text text not null);\n" +
    "select framework_share('note_of_node');\n" +
    "do $$ begin execute format('grant insert, update, delete on note_of_node to %I', " +
    "framework_user('app')); execute format('grant insert, update, delete on note_of_node " +
    "to %I', framework_user('across')); end $$;\n",
};

let served: Awaited<ReturnType<typeof servedDatabase>>;

function opened(timeoutMs: number, runtime: "node" | "worker"): Promise<unknown> {
  return openPostgres<Tables>({
    ...credentials(served),
    timeoutMs,
    runtime,
    withoutCustomer: ["note_of_node"],
  });
}

describe.skipIf(verdict !== "run")("from Node.js", () => {
  let pool: Pool;

  beforeAll(async () => {
    served = await servedDatabase(NOTE_OF_NODE);
    pool = new Pool({ connectionString: served.admin });
    pool.on("error", () => undefined);
  });

  afterAll(async () => {
    await pool.end();
    await closePools();
    await served.drop();
  });

  test("a limit a Worker may not give is taken here", async () => {
    const store = (await opened(LONGEST_MS + 10_000, "node")) as Awaited<
      ReturnType<typeof openPostgres<Tables>>
    >;
    const database = everyCustomer(store);
    expect(await database.run(database.query.selectFrom("note_of_node").select("id"))).toEqual([]);
  });

  test("a context here is given the pool, so two of its queries do not wait", async () => {
    // The mirror of the Worker: there, one context is one connection and the second
    // query waits. Here `inContext` hands back the pool, and two queries of the same
    // context run at the same time — which is why the mistake below ends differently.
    const store = (await opened(4000, "node")) as Awaited<ReturnType<typeof openPostgres<Tables>>>;
    const context = createContext({ requestId: "two", origin: "api", log: memoryLogger() });
    const database = store.inContext(context);

    const at = Date.now();
    await Promise.all([
      database.run(database.query.selectFrom("note_of_node").select("id")),
      database.run(database.query.selectFrom("note_of_node").select("id")),
    ]);
    const took = Date.now() - at;
    await endContext(context);
    // Nothing was registered on the context, because nothing was opened for it.
    expect(took).toBeLessThan(4000);
  });

  test("asked to behave as a Worker, it refuses that limit here too", async () => {
    // The option is what the tests of the other runtime force, so it has to do
    // something: a store that measured the runtime and ignored what it was told would
    // make every Worker test of this package a test of Node.js.
    const refused = await opened(LONGEST_MS + 1, "worker").then(
      () => "it opened",
      (error: unknown) => (isAppError(error) ? error.code : String(error)),
    );
    expect(refused).toBe("database_timeout_too_long");
  });

  test("the client of the outside, used inside a transaction, writes outside it", async () => {
    const store = (await opened(4000, "node")) as Awaited<ReturnType<typeof openPostgres<Tables>>>;
    // The database of every customer, because this table has none: what is being written
    // down here is where the row of the mistake ends up, and the user that may write it
    // is beside the point.
    const database = everyCustomer(store);

    const outcome = await database
      .transaction(async (tx) => {
        await tx.run(
          tx.query.insertInto("note_of_node").values({ id: "inside", text: "by the transaction" }),
        );
        // The mistake: the client of the outside. Here it does not wait, because the
        // pool hands it a second connection — and a second connection is a second
        // transaction, which the undoing of the first one never touches.
        await database.run(
          database.query
            .insertInto("note_of_node")
            .values({ id: "outside", text: "around the transaction" }),
        );
        throw new Error("and then the transaction failed");
      })
      .then(
        () => "it ended",
        (error: unknown) => (isAppError(error) ? error.code : String(error)),
      );

    // An error that is not ours is read as the database failing, which is what
    // middag-io/middag-js-framework#13 settled; what this test is about is the row.
    expect(outcome).toBe("database_failed");
    const left = await pool.query("select id from note_of_node order by id");
    // What the transaction wrote is gone. What the outer client wrote is still there,
    // which is the whole point of writing this down: the same mistake has two different
    // endings, and in Node.js the ending is a row nobody meant to keep.
    expect(left.rows).toEqual([{ id: "outside" }]);
  });
});
