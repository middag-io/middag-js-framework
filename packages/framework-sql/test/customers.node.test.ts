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
import { asOneUser } from "./support/users.js";

const verdict = verdictOn(DATABASE !== undefined, process.env["CI"] === "true");

test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

const address = DATABASE ?? "postgres://nobody@127.0.0.1:1/none";
const owner = new Pool({ connectionString: address });
const lines = new WeakMap<Context, readonly Record<string, unknown>[]>();

const needs: FilterNeeds = {
  named: "Postgres",
  transactions: true,
  store(): Promise<Store<FilterTables, Database<FilterTables>>> {
    return openPostgres<FilterTables>({
      ...asOneUser(address),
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

if (verdict === "run") {
  await owner.query("drop table if exists memo_tag");
  await owner.query("drop table if exists memo");
  await owner.query("drop table if exists catalogue");
  await owner.query(
    "create table memo (id text primary key, customer_ref text not null, text text not null)",
  );
  await owner.query(
    "create table memo_tag (id text primary key, customer_ref text not null, memo_id text not null)",
  );
  await owner.query("create table catalogue (id text primary key, name text not null)");
}

const seen = verdict === "run" ? await theFilterByCustomer(needs) : [];

describe.skipIf(verdict !== "run")("the filter by customer", () => {
  // The proof that each form is testing the filter — the same suite with the filter taken
  // out, where every form then fails — is in `customers.workers.test.ts`. It is the same
  // expression and the same plugin either way, and D1 is where it costs no database that
  // the rest of this suite is also using.
  afterAll(async () => {
    await owner.end();
    await closePools();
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
