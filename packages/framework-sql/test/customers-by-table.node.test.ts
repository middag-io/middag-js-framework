/**
 * The filter follows the table, on a real Postgres.
 *
 * The filter **alone**: the queries are written by the filter of the package and sent by a
 * connection of the administrator, in a database of this file with no policy in it. Opened
 * by `openPostgres` the policies would answer for the filter, and the cases would pass with
 * the filter gone.
 */
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from "kysely";
import { Pool } from "pg";
import { createContext } from "@middag-io/framework";
import { memoryLogger } from "@middag-io/framework/testing";
import { customersOf } from "../src/customers.js";
import { WITHOUT_CUSTOMER } from "../src/testing.js";
import type { FilterTables, MemoRow } from "../src/testing.js";
import type { Database } from "../src/client.js";
import { BY_TABLE, TABLES_BACK } from "./support/by-table.js";
import { verdictOn, whyItFailed } from "./support/needs.js";
import { freshDatabase } from "./support/postgres.js";
import { DATABASE } from "./support/where.js";

const verdict = verdictOn(DATABASE !== undefined, process.env["CI"] === "true");

test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

const own = verdict === "run" ? await freshDatabase() : undefined;
const pool = new Pool({ connectionString: own?.url ?? "postgres://nobody@127.0.0.1:1/none" });

const compiler = new Kysely<FilterTables>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (db) => new PostgresIntrospector(db),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});

/** The client, with only what the cases ask of it: a query compiled and sent. */
const sending = {
  query: compiler,
  async run(query: { compile(): { sql: string; parameters: readonly unknown[] } }) {
    const { sql, parameters } = query.compile();
    return (await pool.query(sql, [...parameters])).rows as unknown;
  },
} as unknown as Database<FilterTables>;

const database = customersOf<FilterTables, Database<FilterTables>>(() => sending, compiler, {
  withoutCustomer: WITHOUT_CUSTOMER,
}).for(
  createContext({
    requestId: "req-test",
    origin: "job",
    log: memoryLogger(),
    customerRef: "a",
    actor: { type: "system", id: "the-tests" },
  }),
);

describe.skipIf(verdict !== "run")("the filter follows the table, on Postgres", () => {
  beforeEach(async () => {
    for (const statement of TABLES_BACK) await pool.query(statement);
  });

  afterAll(async () => {
    await pool.end();
    await own?.drop();
  });

  for (const one of BY_TABLE.filter((each) => each.only !== "D1")) {
    test(one.name, async () => {
      const saw = await one.run({
        database,
        memos: async () =>
          (await pool.query<MemoRow>("select id, customer_ref, text from memo order by id")).rows,
      });
      expect(saw).toEqual(one.wanted);
    });
  }
});
