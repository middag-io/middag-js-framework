/**
 * The same as `customers-own-queries.test.ts`, on the local D1, where the filter is the
 * whole barrier: what was refused left the rows as they were.
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, test } from "vitest";
import { createContext } from "@middag-io/framework";
import type { Context } from "@middag-io/framework";
import { memoryLogger } from "@middag-io/framework/testing";
import { openD1 } from "../src/d1.js";
import type { D1Binding } from "../src/d1.js";
import { WITHOUT_CUSTOMER } from "../src/testing.js";
import type { FilterTables } from "../src/testing.js";
import { TABLES_BACK } from "./support/by-table.js";

const d1 = (env as unknown as { D1: D1Database }).D1;

const { customers } = openD1<FilterTables>({
  database: d1 as unknown as D1Binding,
  timeoutMs: 2000,
  withoutCustomer: WITHOUT_CUSTOMER,
});

const contextOf = (customerRef: string | null): Context =>
  createContext({
    requestId: "req-test",
    origin: "job",
    log: memoryLogger(),
    customerRef,
    actor: { type: "system", id: "the-tests" },
  });

const a = customers.for(contextOf("a"));
const every = customers.across(contextOf(null), "the nightly list");

beforeEach(async () => {
  for (const statement of TABLES_BACK) await d1.exec(statement);
});

test("what every customer's database built is not run for one of them", async () => {
  await expect(a.run(every.query.selectFrom("memo").select("id"))).rejects.toMatchObject({
    code: "customer_mismatch",
  });
  await expect(a.run(every.query.deleteFrom("memo"))).rejects.toMatchObject({
    code: "customer_mismatch",
  });
  await expect(
    a.atomic([every.expectRows(every.query.deleteFrom("memo"), 2)]),
  ).rejects.toMatchObject({ code: "statement_unknown" });

  expect(await every.run(every.query.selectFrom("memo").select("id").orderBy("id"))).toEqual([
    { id: "n1" },
    { id: "n2" },
  ]);
});

test("a step of its own is run, and its guard holds", async () => {
  const change = a.query.updateTable("memo").set({ text: "x" });
  await a.atomic([a.expectRows(change, 1)]);
  await expect(a.atomic([a.expectRows(change, 2)])).rejects.toMatchObject({
    code: "rows_unexpected",
  });
});

test("a blank customer opens nothing", () => {
  expect(() => customers.for(contextOf(""))).toThrow(/carries no customer/);
});
