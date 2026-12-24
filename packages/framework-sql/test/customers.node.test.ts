/**
 * The suite of the filter by customer, on a real Postgres.
 *
 * The same function `customers.workers.test.ts` runs on D1, and the same one the proof of
 * `middag-io/middag-js-framework#27` runs from the packed package. A filter that held on
 * one database and not on the other would be no filter a project could be moved behind.
 */
import { afterAll, describe, expect, test } from "vitest";
import { Pool } from "pg";
import { createContext } from "@middag-io/framework";
import type { Context } from "@middag-io/framework";
import { memoryLogger } from "@middag-io/framework/testing";
import { closePools, openPostgres } from "../src/postgres.js";
import { theFilterByCustomer, WITHOUT_CUSTOMER } from "../src/testing.js";
import type { FilterNeeds, FilterTables, MemoRow } from "../src/testing.js";
import type { Database, Store } from "../src/client.js";
import { verdictOn, whyItFailed } from "./support/needs.js";
import { DATABASE } from "./support/where.js";
import { credentials, servedDatabase } from "./support/served.js";

const verdict = verdictOn(DATABASE !== undefined, process.env["CI"] === "true");

test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

/**
 * A database of its own, in the shape a project is told to build one: an owner that runs
 * the migrations, three ordinary users that do not, and the tables protected by
 * `framework_protect`.
 *
 * It ran on the shared database, as the administrator of the server, until the start read
 * the database. A superuser ignores every policy, so what that measured was the filter
 * alone — which is this suite's subject, but the second barrier was then nowhere in the
 * run and a table with no policy would have passed as readily.
 */
const served =
  verdictOn(DATABASE !== undefined, process.env["CI"] === "true") === "run"
    ? await servedDatabase({
        "0001_memos.sql":
          "create table memo (id text primary key, customer_ref text not null, text text not null);\n" +
          "create table memo_tag (id text primary key, customer_ref text not null, memo_id text not null);\n" +
          "create table catalogue (id text primary key, name text not null);\n" +
          "select framework_protect('memo');\n" +
          "select framework_protect('memo_tag');\n" +
          "select framework_share('catalogue');\n" +
          // `framework_share` gives reading and nothing else, on purpose: a service that
          // writes a table of no customer says so itself, with a grant a reader of the
          // migration can see. This suite writes to it, so this migration says it.
          "do $$ begin execute format('grant insert, update, delete on catalogue to %I', " +
          "framework_user('app')); end $$;\n",
      })
    : undefined;

const owner = new Pool({
  connectionString: served?.admin ?? "postgres://nobody@127.0.0.1:1/none",
});
owner.on("error", () => undefined);
const lines = new WeakMap<Context, readonly Record<string, unknown>[]>();

const needs: FilterNeeds = {
  named: "Postgres",
  transactions: true,
  store(): Promise<Store<FilterTables, Database<FilterTables>>> {
    return openPostgres<FilterTables>({
      ...credentials(served as NonNullable<typeof served>),
      timeoutMs: 5_000,
      withoutCustomer: WITHOUT_CUSTOMER,
    });
  },
  async reset(): Promise<void> {
    // The tables are made once, in `beforeAll`: a `drop` and a `create` for each of fifty
    // cases is a lock taken and given back fifty times, on a database the rest of this
    // suite is using at the same time, and that is how a run starts timing out.
    await owner.query("truncate memo, memo_tag, catalogue");
    await owner.query(
      "insert into memo (id, customer_ref, text) values ('n1', 'a', 'one'), ('n2', 'b', 'two')",
    );
    await owner.query(
      "insert into memo_tag (id, customer_ref, memo_id) values ('t1', 'a', 'n1'), ('t2', 'b', 'n2')",
    );
    await owner.query("insert into catalogue (id, name) values ('p1', 'the plan')");
  },
  async memos(): Promise<readonly MemoRow[]> {
    const read = await owner.query<MemoRow>("select id, customer_ref, text from memo order by id");
    return read.rows;
  },
  context(customerRef: string | null): Context {
    const log = memoryLogger();
    const context = createContext({
      requestId: "req-test",
      origin: "job",
      log,
      customerRef,
      actor: { type: "system", id: "the-tests" },
    });
    lines.set(context, log.lines);
    return context;
  },
  lastLine(context: Context): Record<string, unknown> | undefined {
    return lines.get(context)?.at(-1);
  },
};

const seen = verdict === "run" ? await theFilterByCustomer(needs) : [];

describe.skipIf(verdict !== "run")("the filter by customer", () => {
  // The proof that each form is testing the filter — the same suite with the filter taken
  // out, where every form then fails — is in `customers.workers.test.ts`. It is the same
  // expression and the same plugin either way, and D1 is where it costs no database that
  // the rest of this suite is also using.
  afterAll(async () => {
    await owner.end();
    await closePools();
    await served?.drop();
  });

  test("the suite looked at everything it has, and not at a part of it", () => {
    // Two more than on D1: the transaction cases, which that database has none of.
    expect(seen.length).toBe(46);
  });

  for (const [at, one] of seen.entries()) {
    test(`${at + 1}. ${one.name}`, () => {
      expect(one.held, one.says).toBe(true);
    });
  }
});
