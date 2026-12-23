/**
 * The tables of the framework, read from a database the migrations made, and held against
 * `contracts/tables.json`. Reading them from the database and not from the text of the
 * files is what makes this say what a project would actually find there.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { readMigrations } from "../src/program/migrations.js";
import { migrate } from "../src/program/runner.js";
import { ask, folderOf, freshDatabase } from "./support/postgres.js";
import { addressOf, verdictOn, whyItFailed } from "./support/needs.js";

const SLOW = 60_000;

// Every test here opens a database of its own and talks to a real Postgres, and the suite
// runs many files at once. The limit is of the file, named once, so that a slow machine
// does not turn into a test that seems to have found something.
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });

const contract: { tables: Record<string, Record<string, string>> } = JSON.parse(
  readFileSync(new URL("../../../contracts/tables.json", import.meta.url), "utf8"),
);

const FRAMEWORK = fileURLToPath(new URL("../migrations/postgres", import.meta.url));

const address = addressOf("TEST_POSTGRES_URL");
const verdict = verdictOn(address !== undefined, process.env["CI"] === "true");

// Asked by the file, because only the file knows it was collected: a job that runs
// another package alone has no database and is not a job that is wrong.
test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

const dropped: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(dropped.splice(0).map((drop) => drop()));
});

async function migrated(): Promise<string> {
  const made = await freshDatabase();
  dropped.push(made.drop);
  await migrate({
    url: made.url,
    environment: "test",
    framework: readMigrations(FRAMEWORK, "framework"),
    project: readMigrations(folderOf({}), "project"),
    waitSeconds: 30,
    plan: false,
  });
  return made.url;
}

describe.skipIf(verdict !== "run")("the tables of the framework", () => {
  test(
    "are the ones the contract names, with the columns it names",
    async () => {
      const url = await migrated();
      const rows = await ask<{
        table_name: string;
        column_name: string;
        data_type: string;
        is_nullable: string;
      }>(
        url,
        `select table_name, column_name, data_type, is_nullable
           from information_schema.columns
          where table_schema = 'public' and table_name like 'framework\\_%'
          order by table_name, column_name`,
      );

      const tables: Record<string, Record<string, string>> = {};
      for (const row of rows) {
        (tables[row.table_name] ??= {})[row.column_name] =
          `${row.data_type}${row.is_nullable === "NO" ? " not null" : ""}`;
      }

      // Both ways: a column taken away is a break, and one added without a word here is a
      // contract that stopped describing the thing.
      expect(tables).toEqual(contract.tables);
    },
    SLOW,
  );

  test("the contract names something, so that agreeing with it means something", () => {
    expect(Object.keys(contract.tables)).toEqual([
      "framework_customer_access",
      "framework_environment",
      "framework_migration",
      "framework_setting",
    ]);
    for (const columns of Object.values(contract.tables)) {
      expect(Object.keys(columns).length).toBeGreaterThan(0);
    }
  });
});
