/**
 * The filter follows the table, on the local D1, where it is the whole barrier.
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, test } from "vitest";
import { createContext } from "@middag-io/framework";
import { memoryLogger } from "@middag-io/framework/testing";
import { openD1 } from "../src/d1.js";
import type { D1Binding } from "../src/d1.js";
import { WITHOUT_CUSTOMER } from "../src/testing.js";
import type { FilterTables, MemoRow } from "../src/testing.js";
import { BY_TABLE, TABLES_BACK } from "./support/by-table.js";

const d1 = (env as unknown as { D1: D1Database }).D1;

const database = openD1<FilterTables>({
  database: d1 as unknown as D1Binding,
  timeoutMs: 2000,
  withoutCustomer: WITHOUT_CUSTOMER,
}).customers.for(
  createContext({
    requestId: "req-test",
    origin: "job",
    log: memoryLogger(),
    customerRef: "a",
    actor: { type: "system", id: "the-tests" },
  }),
);

beforeEach(async () => {
  for (const statement of TABLES_BACK) await d1.exec(statement);
});

for (const one of BY_TABLE.filter((each) => each.only !== "Postgres")) {
  test(one.name, async () => {
    const saw = await one.run({
      database,
      memos: async () => {
        const read = await d1.prepare("select id, customer_ref, text from memo order by id").all();
        return read.results as unknown as MemoRow[];
      },
    });
    expect(saw).toEqual(one.wanted);
  });
}
