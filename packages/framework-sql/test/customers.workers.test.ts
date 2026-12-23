/**
 * The suite of the filter by customer, on the local D1.
 *
 * The cases are in `src/customer-suite.ts`, which this package publishes: the proof of
 * `middag-io/middag-js-framework#27` runs the same function from the packed tarball. Here
 * each answer it gives becomes a test of its own, so a failure says which case failed and
 * not how many.
 */
import { env } from "cloudflare:test";
import { expect, test } from "vitest";
import { createContext } from "@middag-io/framework";
import type { Context } from "@middag-io/framework";
import { memoryLogger } from "@middag-io/framework/testing";
import { openD1 } from "../src/d1.js";
import type { D1Binding } from "../src/d1.js";
// By name, so that the entry of the package is proved, and from the source, so that the
// coverage counts what these tests run.
import { theFilterByCustomer as byName } from "@middag-io/framework-sql/testing";
import {
  allHeld,
  theFilterByCustomer,
  whatFailed,
  withoutTheFilter,
  WITHOUT_CUSTOMER,
} from "../src/testing.js";
import type { FilterNeeds, FilterTables, MemoRow } from "../src/testing.js";
import type { Database, Store } from "../src/client.js";

const d1 = (env as unknown as { D1: D1Database }).D1;

const lines = new WeakMap<Context, readonly Record<string, unknown>[]>();

const needs: FilterNeeds = {
  named: "D1",
  transactions: false,
  store(): Promise<Store<FilterTables, Database<FilterTables>>> {
    return Promise.resolve(
      openD1<FilterTables>({
        database: d1 as unknown as D1Binding,
        timeoutMs: 2000,
        withoutCustomer: WITHOUT_CUSTOMER,
      }),
    );
  },
  async reset(): Promise<void> {
    await d1.exec("drop table if exists memo_tag");
    await d1.exec("drop table if exists memo");
    await d1.exec("drop table if exists catalogue");
    await d1.exec(
      "create table memo (id text primary key, customer_ref text not null, text text not null)",
    );
    await d1.exec(
      "create table memo_tag (id text primary key, customer_ref text not null, memo_id text not null)",
    );
    await d1.exec("create table catalogue (id text primary key, name text not null)");
    await d1.exec(
      "insert into memo (id, customer_ref, text) values ('n1', 'a', 'one'), ('n2', 'b', 'two')",
    );
    await d1.exec(
      "insert into memo_tag (id, customer_ref, memo_id) values ('t1', 'a', 'n1'), ('t2', 'b', 'n2')",
    );
    await d1.exec("insert into catalogue (id, name) values ('p1', 'the plan')");
  },
  async memos(): Promise<readonly MemoRow[]> {
    const answer = await d1.prepare("select id, customer_ref, text from memo order by id").all();
    return answer.results as unknown as MemoRow[];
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

test("the suite is reached by the name of the package, and not only from the source", () => {
  // Two instances of the same module: `@middag-io/framework-sql/testing` reads `dist`, and
  // the line below reads `src`, which is what the coverage counts. What is proved here is
  // that the entry exists and carries it.
  expect(typeof byName).toBe("function");
  expect(byName.name).toBe(theFilterByCustomer.name);
});

const seen = await theFilterByCustomer(needs);

test("the suite looked at everything it has, and not at a part of it", () => {
  // A suite that ended early reads like one that passed, so the count is held here: the
  // ten forms, the writes, the plain SQL, every customer at once, and the transactions.
  expect(seen.length).toBe(44);
});

for (const [at, one] of seen.entries()) {
  test(`${at + 1}. ${one.name}`, () => {
    expect(one.held, one.says).toBe(true);
  });
}

// ---------------------------------------------------------------------------------------
// The proof of the suite above.
//
// Every one of the ten forms is run again with the filter taken out, and what is asserted
// is that each of them then **fails**: a form that answered the same either way was never
// testing the filter, and would go on passing the day the filter stopped working. It also
// shows the suite doing what a suite here has to do — saying which cases failed, by name,
// instead of throwing at the first of them.
const loose: FilterNeeds = {
  ...needs,
  async store() {
    const store = await needs.store();
    const customers = withoutTheFilter<FilterTables>(store, needs.context(null));
    return { ...store, customers };
  },
};

const whenLoose = await theFilterByCustomer(loose);

test("with no filter, every form of reading and writing fails", () => {
  const failed = whatFailed(whenLoose).map((one) => one.name);
  for (const form of [
    "select",
    "select with or",
    "a table under another name",
    "join",
    "left join",
    "a query inside a query",
    "a common table expression",
    "union",
    "update",
    "delete",
  ]) {
    expect(failed, `${form} answered the same with no filter`).toContain(
      `${form}: no row of another customer, on ${needs.named}`,
    );
  }
});

test("and the suite says so case by case, rather than stopping at the first", () => {
  // It looked at everything either way, and what it answered carries words to act on.
  expect(whenLoose.length).toBe(seen.length);
  expect(allHeld(whenLoose)).toBe(false);
  for (const one of whatFailed(whenLoose)) expect(one.says).not.toBe("");
});

test("what the filter refuses is let through when it is not there", () => {
  // The refusals are the filter's too: with it gone, plain SQL and an insert of another
  // customer are simply sent, and the cases that expected a refusal say so.
  const failed = whatFailed(whenLoose).map((one) => one.name);
  expect(failed).toContain(`plain SQL in a where is refused, on ${needs.named}`);
  expect(failed).toContain(
    `an insert with another customer is refused before the database, on ${needs.named}`,
  );
});
