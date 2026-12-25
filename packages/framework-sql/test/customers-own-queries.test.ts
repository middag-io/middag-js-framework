/**
 * The database of a customer runs what it built, and nothing else.
 *
 * The client here writes down what it was asked to send and sends nothing, so that a
 * refusal is seen as what it is: nothing reached a database. `customers-own-queries.workers.test.ts`
 * asks the same of a real D1.
 */
import { beforeEach, expect, test } from "vitest";
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from "kysely";
import type { Compilable } from "kysely";
import { createContext } from "@middag-io/framework";
import type { Context } from "@middag-io/framework";
import { memoryLogger } from "@middag-io/framework/testing";
import { customersOf } from "../src/customers.js";
import { heldStep, stepOf } from "../src/statements.js";
import { WITHOUT_CUSTOMER } from "../src/testing.js";
import type { FilterTables } from "../src/testing.js";
import type { Database, PostgresDatabase, Statement } from "../src/client.js";

const compiler = new Kysely<FilterTables>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (db) => new PostgresIntrospector(db),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});

const sent: string[] = [];
beforeEach(() => void (sent.length = 0));

const client = {};
const inner = {
  query: compiler,
  async run(query: Compilable<unknown>) {
    sent.push(query.compile().sql);
    return [];
  },
  async atomic(steps: readonly (Compilable<unknown> | Statement)[]) {
    const all = steps.map((step) =>
      "compile" in step ? step.compile().sql : stepOf(client, step).write.compile().sql,
    );
    sent.push(...all);
  },
  expectRows: (write: Compilable<unknown>, rows: number, code = "rows_unexpected") =>
    heldStep(client, { write, rows, code }),
} as unknown as Database<FilterTables>;

const customers = customersOf<FilterTables, PostgresDatabase<FilterTables>>(
  () => ({ ...inner, transaction: (work) => work(inner) }),
  compiler,
  {
    withoutCustomer: WITHOUT_CUSTOMER,
    acrossWith: () => ({ ...inner, transaction: (work) => work(inner) }),
  },
);

function contextOf(customerRef: string | null): Context {
  return createContext({
    requestId: "req-test",
    origin: "job",
    log: memoryLogger(),
    customerRef,
    actor: { type: "system", id: "the-tests" },
  });
}

const a = customers.for(contextOf("a"));
const b = customers.for(contextOf("b"));
const every = customers.across(contextOf(null), "the nightly list");
const memos = (database: Database<FilterTables>) => database.query.selectFrom("memo").select("id");

test("a blank customer is no customer", () => {
  for (const blank of [null, "", " ", "\t\n"]) {
    expect(() => customers.for(contextOf(blank)), JSON.stringify(blank)).toThrow(
      expect.objectContaining({ code: "customer_required" }) as Error,
    );
  }
});

test("a query is run by the database that built it, or by another of the same customer", async () => {
  await a.run(memos(a));
  await customers.for(contextOf("a")).run(memos(a));
  await a.atomic([memos(a), a.expectRows(a.query.deleteFrom("memo"), 1)]);
  expect(sent).toHaveLength(4);
  for (const sql of sent) expect(sql).toContain('"customer_ref" = $1');
});

test("a query of every customer, or of another one, is refused before it is sent", async () => {
  const mismatched = { code: "customer_mismatch" };
  for (const other of [every, b]) {
    await expect(a.run(memos(other))).rejects.toMatchObject(mismatched);
    await expect(a.atomic([memos(a), memos(other)])).rejects.toMatchObject(mismatched);
    await expect(a.atomic([a.expectRows(memos(other), 1)])).rejects.toMatchObject(mismatched);
    await expect(a.transaction((tx) => tx.run(memos(other)))).rejects.toMatchObject(mismatched);
  }
  // One that no builder made at all.
  const byHand = { compile: () => ({ sql: "select 1", parameters: [] }) };
  await expect(a.run(byHand as unknown as Compilable<unknown>)).rejects.toMatchObject(mismatched);
  expect(sent).toEqual([]);
});

test("a step is of the customer that made it", async () => {
  for (const other of [every, b]) {
    const step = other.expectRows(memos(other), 1);
    await expect(a.atomic([step])).rejects.toMatchObject({ code: "statement_unknown" });
  }
  expect(sent).toEqual([]);
});

test("a query of every customer inside one of a customer is filtered with the rest of it", async () => {
  await a.run(a.query.selectFrom(memos(every).as("inside")).select("inside.id"));
  expect(sent[0]).toContain('"memo"."customer_ref" = $1');
});

test("across still runs what any of them built", async () => {
  await every.run(memos(every));
  await every.run(memos(a));
  expect(sent).toHaveLength(2);
});
