/**
 * The runner, on a real Postgres. Every test here has its own database, so what one leaves
 * behind cannot make another one pass.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { isAppError } from "@middag-io/framework";
import pg from "pg";
import { readMigrations } from "../src/program/migrations.js";
import type { MigrationFile } from "../src/program/migrations.js";
import { LOCK, migrate, readState } from "../src/program/runner.js";
import type { RunnerOptions } from "../src/program/runner.js";
import { ask, folderOf, freshDatabase, tablesOf } from "./support/postgres.js";
import { addressOf, verdictOn, whyItFailed } from "./support/needs.js";

/** A whole run of twenty pairs of runners takes longer than a test is given by default. */
const SLOW = 120_000;

// Every test here opens a database of its own and talks to a real Postgres, and the suite
// runs many files at once. The limit is of the file, named once, so that a slow machine
// does not turn into a test that seems to have found something.
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });

const address = addressOf("TEST_POSTGRES_URL");
const verdict = verdictOn(address !== undefined, process.env["CI"] === "true");

// Asked by the file, because only the file knows it was collected: a job that runs
// another package alone has no database and is not a job that is wrong.
test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

const FRAMEWORK = fileURLToPath(new URL("../migrations/postgres", import.meta.url));

function options(url: string, dir: string, more: Partial<RunnerOptions> = {}): RunnerOptions {
  return {
    url,
    environment: "test",
    framework: readMigrations(FRAMEWORK, "framework"),
    project: readMigrations(dir, "project"),
    waitSeconds: 60,
    plan: false,
    ...more,
  };
}

async function codeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (cause) {
    return isAppError(cause) ? cause.code : `not an AppError: ${String(cause)}`;
  }
  return "nothing was refused";
}

function namesOf(applied: readonly MigrationFile[]): readonly string[] {
  return applied.map((file) => `${file.source} ${file.file}`);
}

const dropped: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(dropped.splice(0).map((drop) => drop()));
});

async function database(): Promise<string> {
  const made = await freshDatabase();
  dropped.push(made.drop);
  return made.url;
}

describe.skipIf(verdict !== "run")("the runner", () => {
  test("an empty database ends with the tables of the framework and of the project", async () => {
    const url = await database();
    const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint primary key);" });

    const report = await migrate(options(url, dir));

    expect(namesOf(report.applied)).toEqual([
      "framework 0000_framework_migration.sql",
      "framework 0001_framework_environment.sql",
      "framework 0002_framework_customer_access.sql",
      "framework 0003_framework_setting.sql",
      "framework 0004_framework_protect.sql",
      "framework 0005_framework_internal.sql",
      "framework 0006_one_user_for_everything.sql",
      "framework 0007_across_reads_every_customer.sql",
      "project 0001_customer.sql",
    ]);
    expect(await tablesOf(url)).toEqual([
      "customer",
      "framework_customer_access",
      "framework_environment",
      "framework_migration",
      "framework_setting",
    ]);
    expect(report.environment).toBe("test");
  });

  test("the second run applies nothing, and the ledger does not apply itself again", async () => {
    const url = await database();
    const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint primary key);" });

    await migrate(options(url, dir));
    const again = await migrate(options(url, dir));

    expect(again.applied).toEqual([]);
    const rows = await ask<{ source: string; number: number; state: string }>(
      url,
      "select source, number, state from framework_migration order by source, number",
    );
    expect(rows).toEqual([
      { source: "framework", number: 0, state: "done" },
      { source: "framework", number: 1, state: "done" },
      { source: "framework", number: 2, state: "done" },
      { source: "framework", number: 3, state: "done" },
      { source: "framework", number: 4, state: "done" },
      { source: "framework", number: 5, state: "done" },
      { source: "framework", number: 6, state: "done" },
      { source: "framework", number: 7, state: "done" },
      { source: "project", number: 1, state: "done" },
    ]);
  });

  test("a database that already has the first migration ends with the same tables", async () => {
    const one = await database();
    const other = await database();
    const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint primary key);" });
    const onlyFramework = folderOf({});

    await migrate(options(one, onlyFramework));
    await migrate(options(one, dir));
    await migrate(options(other, dir));

    expect(await tablesOf(one)).toEqual(await tablesOf(other));
  });

  test("--plan changes nothing, not even the table of migrations", async () => {
    const url = await database();
    const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint primary key);" });

    const report = await migrate(options(url, dir, { plan: true }));

    expect(namesOf(report.pending)).toEqual([
      "framework 0000_framework_migration.sql",
      "framework 0001_framework_environment.sql",
      "framework 0002_framework_customer_access.sql",
      "framework 0003_framework_setting.sql",
      "framework 0004_framework_protect.sql",
      "framework 0005_framework_internal.sql",
      "framework 0006_one_user_for_everything.sql",
      "framework 0007_across_reads_every_customer.sql",
      "project 0001_customer.sql",
    ]);
    expect(report.applied).toEqual([]);
    // Not "no customer table": no table at all, the ledger of the runner included.
    expect(await tablesOf(url)).toEqual([]);
  });

  test("--plan on a database that was migrated writes no row either", async () => {
    const url = await database();
    const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint primary key);" });
    await migrate(options(url, dir));
    const before = await ask(url, "select * from framework_migration order by source, number");

    const more = folderOf({
      "0001_customer.sql": "create table customer (id bigint primary key);",
      "0002_order.sql": "create table an_order (id bigint primary key);",
    });
    const report = await migrate(options(url, more, { plan: true }));

    expect(namesOf(report.pending)).toEqual(["project 0002_order.sql"]);
    expect(await ask(url, "select * from framework_migration order by source, number")).toEqual(
      before,
    );
    expect(await tablesOf(url)).not.toContain("an_order");
  });

  test(
    "two runners at the same time, twenty times: each file runs once",
    async () => {
      for (let round = 0; round < 20; round++) {
        const url = await database();
        const dir = folderOf({
          "0001_tally.sql": "create table tally (n integer not null);",
          "0002_one.sql": "insert into tally (n) values (1);",
        });

        const both = await Promise.allSettled([
          migrate(options(url, dir)),
          migrate(options(url, dir)),
        ]);

        const rows = await ask<{ n: number }>(url, "select n from tally");
        expect(rows, `round ${round}: the file ran ${rows.length} times`).toHaveLength(1);
        const ledger = await ask<{ count: string }>(
          url,
          "select count(*) as count from framework_migration",
        );
        expect(ledger[0]?.count, "eight of the framework and two of the project").toBe("10");
        expect(both.some((end) => end.status === "fulfilled")).toBe(true);
      }
    },
    SLOW,
  );

  test(
    "with the lock turned off, two runners at the same time: the file still runs once",
    async () => {
      // The lock is not what makes a file run once: the row written before it is. With the
      // lock off, the second runner waits on that row and then fails on its key.
      for (let round = 0; round < 20; round++) {
        const url = await database();
        const dir = folderOf({
          "0001_tally.sql": "create table tally (n integer not null);",
          "0002_one.sql": "insert into tally (n) values (1);",
        });

        const both = await Promise.allSettled([
          migrate(options(url, dir, { lock: false })),
          migrate(options(url, dir, { lock: false })),
        ]);

        const rows = await ask<{ n: number }>(url, "select n from tally");
        expect(rows, `round ${round}: the file ran ${rows.length} times`).toHaveLength(1);
        expect(both.some((end) => end.status === "fulfilled")).toBe(true);

        // The one that lost failed **on the row**, which is what the row written before
        // the file buys: it waits there and stops. A runner that wrote the row after the
        // file would get this far into somebody else's `create table` and fail on that
        // instead, having done the work twice to find out.
        for (const end of both) {
          if (end.status === "rejected") {
            const seen = isAppError(end.reason) ? end.reason.code : String(end.reason);
            expect(
              seen,
              `round ${round}: ${String((end.reason as { cause?: unknown }).cause)}`,
            ).toBe("migration_running");
          }
        }
      }
    },
    SLOW,
  );

  test(
    "the row before the file is what stops a file that cannot be undone from running twice",
    async () => {
      // A file inside a transaction is held by the transaction: run it twice and the second
      // one is undone with its row. A file that runs alone is not, so the order of the two
      // is the only thing between it and running twice. The lock is off here on purpose:
      // what is under test is the ledger, and with the lock on the two never meet.
      for (let round = 0; round < 20; round++) {
        const url = await database();
        const dir = folderOf({
          "0001_tally.sql": "create table tally (n integer not null);",
          "0002_alone.sql": "-- no-transaction\ninsert into tally (n) values (1);",
        });

        await Promise.allSettled([
          migrate(options(url, dir, { lock: false })),
          migrate(options(url, dir, { lock: false })),
        ]);

        const rows = await ask<{ n: number }>(url, "select n from tally");
        expect(
          rows,
          `round ${round}: the file that runs alone ran ${rows.length} times`,
        ).toHaveLength(1);
      }
    },
    SLOW,
  );

  test("a file that takes the lock away stops the next one, and it does not run", async () => {
    const url = await database();
    const dir = folderOf({
      // What a connection that lost its session looks like from inside the run.
      "0001_let_go.sql": "create table let_go (n integer);\nselect pg_advisory_unlock_all();",
      "0002_after.sql": "create table after_it (n integer);",
    });

    expect(await codeOf(() => migrate(options(url, dir)))).toBe("migration_running");

    const tables = await tablesOf(url);
    expect(tables).toContain("let_go");
    expect(tables).not.toContain("after_it");
  });

  test("a runner that cannot have the lock stops, and changes nothing", async () => {
    const url = await database();
    const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint primary key);" });

    const other = new pg.Client({ connectionString: url });
    await other.connect();
    await other.query("select pg_advisory_lock($1::int, $2::int)", [LOCK.classid, LOCK.objid]);
    try {
      expect(await codeOf(() => migrate(options(url, dir, { waitSeconds: 1 })))).toBe(
        "migration_running",
      );
      expect(await tablesOf(url)).toEqual([]);
    } finally {
      await other.end();
    }
  });

  test("a file that fails in the middle leaves nothing of itself, and the next run starts from it", async () => {
    const url = await database();
    const dir = folderOf({
      "0001_good.sql": "create table good (n integer);",
      "0002_bad.sql": "create table bad (n integer);\nselect 1 / 0;",
    });

    expect(await codeOf(() => migrate(options(url, dir)))).toBe("migration_failed");
    // The framework ran whole; what the project left behind is nothing at all.
    expect(await tablesOf(url)).toEqual([
      "framework_customer_access",
      "framework_environment",
      "framework_migration",
      "framework_setting",
      "good",
    ]);
    const rows = await ask<{ number: number }>(
      url,
      "select number from framework_migration where source = 'project'",
    );
    expect(rows).toEqual([{ number: 1 }]);

    const fixed = folderOf({
      "0001_good.sql": "create table good (n integer);",
      "0002_bad.sql": "create table bad (n integer);",
    });
    const report = await migrate(options(url, fixed));
    // The framework was whole already: what is left to do is the file that failed.
    expect(namesOf(report.applied)).toEqual(["project 0002_bad.sql"]);
  });

  test("a file that runs alone and fails leaves its row started, and the next run stops", async () => {
    const url = await database();
    const dir = folderOf({ "0001_alone.sql": "-- no-transaction\nselect 1 / 0;" });

    expect(await codeOf(() => migrate(options(url, dir)))).toBe("migration_failed");
    const rows = await ask<{ state: string }>(
      url,
      "select state from framework_migration where source = 'project'",
    );
    expect(rows).toEqual([{ state: "started" }]);

    expect(await codeOf(() => migrate(options(url, dir)))).toBe("migration_unfinished");
  });

  test("a file that runs alone does what Postgres refuses inside a transaction", async () => {
    const url = await database();
    const dir = folderOf({
      "0001_tally.sql": "create table tally (n integer not null);",
      "0002_index.sql": "-- no-transaction\ncreate index concurrently tally_n on tally (n);",
    });

    const report = await migrate(options(url, dir));

    expect(namesOf(report.applied)).toContain("project 0002_index.sql");
    const rows = await ask<{ indexname: string }>(
      url,
      "select indexname from pg_indexes where tablename = 'tally'",
    );
    expect(rows.map((row) => row.indexname)).toContain("tally_n");
  });

  test("a file whose sha changed after it ran is refused, and nothing runs", async () => {
    const url = await database();
    const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint primary key);" });
    await migrate(options(url, dir));
    const before = await tablesOf(url);

    writeFileSync(
      join(dir, "0001_customer.sql"),
      "create table customer (id bigint primary key);\n",
    );
    writeFileSync(join(dir, "0002_order.sql"), "create table an_order (id bigint primary key);");

    expect(await codeOf(() => migrate(options(url, dir)))).toBe("migration_changed");
    expect(await tablesOf(url)).toEqual(before);
  });

  test("a file that was applied and is no longer there is refused", async () => {
    const url = await database();
    const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint primary key);" });
    await migrate(options(url, dir));

    expect(await codeOf(() => migrate(options(url, folderOf({}))))).toBe("migration_missing");
  });

  test("a number below the last one applied is refused, and nothing runs", async () => {
    const url = await database();
    const dir = folderOf({ "0002_customer.sql": "create table customer (id bigint primary key);" });
    await migrate(options(url, dir));
    const before = await tablesOf(url);

    writeFileSync(join(dir, "0001_late.sql"), "create table late (id bigint primary key);");

    expect(await codeOf(() => migrate(options(url, dir)))).toBe("migration_out_of_order");
    expect(await tablesOf(url)).toEqual(before);
  });

  test("another environment is refused before any change", async () => {
    const url = await database();
    const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint primary key);" });
    await migrate(options(url, dir));
    const before = await tablesOf(url);

    writeFileSync(join(dir, "0002_order.sql"), "create table an_order (id bigint primary key);");

    expect(await codeOf(() => migrate(options(url, dir, { environment: "production" })))).toBe(
      "environment_mismatch",
    );
    // Before any change: the file that was waiting is still waiting.
    expect(await tablesOf(url)).toEqual(before);
  });

  test("a framework_migration that this runner did not make is refused", async () => {
    const url = await database();
    await ask(url, "create table framework_migration (whatever text)");

    expect(await codeOf(() => migrate(options(url, folderOf({}))))).toBe(
      "migration_ledger_unknown",
    );
  });

  test("the ledger holding no row of its own is a ledger this runner did not make", async () => {
    const url = await database();
    // The table, made by hand from the file of the framework and nothing else: the shape
    // is right and the bookkeeping is empty, which is not the same as a fresh database.
    const [ledger] = readMigrations(FRAMEWORK, "framework");
    await ask(url, (ledger as MigrationFile).sql);

    expect(await codeOf(() => migrate(options(url, folderOf({}))))).toBe(
      "migration_ledger_unknown",
    );
    expect(await tablesOf(url)).toEqual(["framework_migration"]);
  });

  test("status reads what is there and changes nothing", async () => {
    const url = await database();
    const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint primary key);" });

    const empty = await readState(options(url, dir, { plan: true }));
    expect(empty.already).toEqual([]);
    expect(namesOf(empty.pending)).toHaveLength(9);
    expect(await tablesOf(url)).toEqual([]);

    await migrate(options(url, dir));
    const full = await readState(options(url, dir, { plan: true }));
    expect(full.already.map((row) => row.name)).toEqual([
      "framework_migration",
      "framework_environment",
      "framework_customer_access",
      "framework_setting",
      "framework_protect",
      "framework_internal",
      "one_user_for_everything",
      "across_reads_every_customer",
      "customer",
    ]);
    expect(full.pending).toEqual([]);
    expect(full.environment).toBe("test");
  });

  test("the address, which carries the password of the owner, is in no message", async () => {
    const away = "postgres://owner:s3cr3t@127.0.0.1:1/nowhere";
    let message = "";
    let code = "";
    try {
      await migrate(options(away, folderOf({})));
    } catch (cause) {
      message = (cause as Error).message;
      code = isAppError(cause) ? cause.code : "";
    }
    expect(code).toBe("database_unavailable");
    expect(message).not.toContain("s3cr3t");
    expect(message).not.toContain("nowhere");
    expect(JSON.stringify(message)).not.toContain("127.0.0.1");
  });
});
