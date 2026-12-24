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
import { asOneUser } from "./support/users.js";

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

const address = DATABASE ?? "postgres://nobody@127.0.0.1:1/none";

describe.skipIf(verdict !== "run")("from Node.js", () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString: address });
    await pool.query("drop table if exists note_of_node");
    await pool.query("create table note_of_node (id text primary key, text text not null)");
  });

  afterAll(async () => {
    await pool.query("drop table if exists note_of_node");
    await pool.end();
    await closePools();
  });

  test("a limit a Worker may not give is taken here", async () => {
    const store = await openPostgres<Tables>({
      ...asOneUser(address),
      timeoutMs: LONGEST_MS + 10_000,
      runtime: "node",
    });
    expect(
      await store.database.run(store.database.query.selectFrom("note_of_node").select("id")),
    ).toEqual([]);
  });

  test("a context here is given the pool, so two of its queries do not wait", async () => {
    // The mirror of the Worker: there, one context is one connection and the second
    // query waits. Here `inContext` hands back the pool, and two queries of the same
    // context run at the same time — which is why the mistake below ends differently.
    const store = await openPostgres<Tables>({
      ...asOneUser(address),
      timeoutMs: 4000,
      runtime: "node",
    });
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
    const refused = await openPostgres<Tables>({
      ...asOneUser(address),
      timeoutMs: LONGEST_MS + 1,
      runtime: "worker",
    }).then(
      () => "it opened",
      (error: unknown) => (isAppError(error) ? error.code : String(error)),
    );
    expect(refused).toBe("database_timeout_too_long");
  });

  test("the client of the outside, used inside a transaction, writes outside it", async () => {
    const store = await openPostgres<Tables>({
      ...asOneUser(address),
      timeoutMs: 4000,
      runtime: "node",
    });
    const database = store.database;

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
