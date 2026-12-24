/**
 * The customer the transaction says it is, which is what the policies of the database
 * compare every row against.
 *
 * These run with the **filter off**, so that what is proved is the second barrier alone.
 * The service connects as a user of its own: a superuser ignores every policy, so a test
 * that used one would pass whatever the policies said.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { createContext } from "@middag-io/framework";
import { memoryLogger } from "@middag-io/framework/testing";
import { readMigrations } from "../src/program/migrations.js";
import { migrate } from "../src/program/runner.js";
import { closePools, openPostgres } from "../src/postgres.js";
import { ask, folderOf, freshDatabase } from "./support/postgres.js";
import { addressOf, verdictOn, whyItFailed } from "./support/needs.js";
import { secret } from "@middag-io/framework";

const SLOW = 60_000;
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });

const FRAMEWORK = fileURLToPath(new URL("../migrations/postgres", import.meta.url));
const APP = `in_txn_app_${process.pid}`;

const address = addressOf("TEST_POSTGRES_URL");
const verdict = verdictOn(address !== undefined, process.env["CI"] === "true");

test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

const dropped: (() => Promise<void>)[] = [];
afterEach(async () => {
  await closePools();
  await Promise.all(dropped.splice(0).map((drop) => drop()));
});

interface Tables {
  invoice: { customer_ref: string; id: string; total: number };
}

/** A database with one protected table and two customers' rows already in it. */
async function given(): Promise<string> {
  const made = await freshDatabase();
  dropped.push(made.drop);
  await ask(made.url, `create role ${APP} login password 'x' nobypassrls`).catch(() => undefined);
  await migrate({
    url: made.url,
    environment: "test",
    framework: readMigrations(FRAMEWORK, "framework"),
    project: readMigrations(
      folderOf({
        "0001_invoice.sql":
          "create table invoice (customer_ref text not null, id text not null, total int not null,\n" +
          "  primary key (customer_ref, id));\nselect framework_protect('invoice');",
      }),
      "project",
    ),
    waitSeconds: 10,
    plan: false,
    users: { mode: "same_user", app: APP, framework: APP, across: APP },
  });
  await ask(made.url, `grant usage on schema public to ${APP}`);
  await ask(
    made.url,
    "insert into invoice values ('A', 'a-1', 10), ('A', 'a-2', 20), ('B', 'b-1', 99)",
  );

  const asTheService = new URL(made.url);
  asTheService.username = APP;
  asTheService.password = "x";
  return asTheService.toString();
}

/** A store of that database, and a context bound to one customer or to none. */
async function storeFor(url: string, customerRef: string | null) {
  // `same_user`, which is what this database was migrated as. Said and not implied: three
  // credentials at one address is `users_apart` with one user behind it, and the start
  // says so by name — which is the shape middag-io/middag-js-framework#18 asks it to
  // catch, and the shape this file had.
  const store = await openPostgres<Tables>({
    app: secret(url),
    framework: "same_user",
    timeoutMs: 5_000,
    runtime: "node",
  });
  const context = createContext({
    requestId: `of-${customerRef ?? "nobody"}`,
    origin: "api",
    log: memoryLogger(),
    ...(customerRef === null ? {} : { customerRef }),
  });
  return store.inContext(context);
}

describe.skipIf(verdict !== "run")("the customer of a transaction", () => {
  test("a context of A reads A and not B, with no filter in the way", async () => {
    const url = await given();
    const database = await storeFor(url, "A");

    const rows = await database.run(database.query.selectFrom("invoice").select("id"));

    expect(rows.map((row) => row.id).sort()).toEqual(["a-1", "a-2"]);
  });

  test("a context of no customer reads nothing at all", async () => {
    // Empty is not a hole: the policy compares the row against it and no row matches.
    const url = await given();
    const database = await storeFor(url, null);

    expect(await database.run(database.query.selectFrom("invoice").select("id"))).toEqual([]);
  });

  test("the customer ends with the transaction, and does not travel with the connection", async () => {
    // The pool hands the same connection to whoever is next. `set_config(..., true)` is
    // what keeps the customer of one request from being the customer of another, and a
    // test that only looked at one request would never see it.
    const url = await given();
    const ofA = await storeFor(url, "A");
    expect(await ofA.run(ofA.query.selectFrom("invoice").select("id"))).toHaveLength(2);

    const ofNobody = await storeFor(url, null);
    expect(await ofNobody.run(ofNobody.query.selectFrom("invoice").select("id"))).toEqual([]);

    const ofB = await storeFor(url, "B");
    expect((await ofB.run(ofB.query.selectFrom("invoice").select("id"))).map((r) => r.id)).toEqual([
      "b-1",
    ]);
  });

  test("a write for another customer is refused by the database", async () => {
    const url = await given();
    const database = await storeFor(url, "A");

    await expect(
      database.run(
        database.query.insertInto("invoice").values({ customer_ref: "B", id: "sneaked", total: 1 }),
      ),
    ).rejects.toThrow();

    // And nothing of it is there.
    expect(
      await ask<{ count: string }>(
        url,
        "select count(*) as count from invoice where id = 'sneaked'",
      ),
    ).toEqual([{ count: "0" }]);
  });

  test("a transaction that failed leaves no customer behind in its connection", async () => {
    const url = await given();
    const ofA = await storeFor(url, "A");

    // What the error says is the client's own business and is tested with it; what this
    // one is about is the connection the failed transaction gave back.
    await expect(
      ofA.transaction(async (tx) => {
        await tx.run(tx.query.selectFrom("invoice").select("id"));
        throw new Error("undone on purpose");
      }),
    ).rejects.toThrow();

    const ofNobody = await storeFor(url, null);
    expect(await ofNobody.run(ofNobody.query.selectFrom("invoice").select("id"))).toEqual([]);
  });
});
