/**
 * The paths the runner takes when something is wrong with the database itself, rather than
 * with the files. A runner of migrations is one of the few things where the path of failure
 * matters more than the happy one: what it does when it cannot read, cannot write or cannot
 * close is the whole of its value.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { isAppError } from "@middag-io/framework";
import { readMigrations } from "../src/program/migrations.js";
import { migrate, readState, shut } from "../src/program/runner.js";
import type { RunnerOptions } from "../src/program/runner.js";
import { ask, folderOf, freshDatabase, tablesOf } from "./support/postgres.js";
import { addressOf, verdictOn, whyItFailed } from "./support/needs.js";
import { fileURLToPath } from "node:url";

const SLOW = 60_000;

// Every test here opens a database of its own and talks to a real Postgres, and the suite
// runs many files at once. The limit is of the file, named once, so that a slow machine
// does not turn into a test that seems to have found something.
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });
const FRAMEWORK = fileURLToPath(new URL("../migrations/postgres", import.meta.url));

const address = addressOf("TEST_POSTGRES_URL");
const verdict = verdictOn(address !== undefined, process.env["CI"] === "true");

test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

test("closing says nothing when closing is what failed", async () => {
  // The one path of the runner that swallows a failure on purpose. Everything that leaves
  // the runner goes through it, so a throw here would take the place of the reason the
  // caller is leaving — including the reason a `migrate` is failing.
  await expect(
    shut({ end: () => Promise.reject(new Error("the socket is already gone")) }),
  ).resolves.toBeUndefined();
  let closed = false;
  await shut({
    end: () => {
      closed = true;
      return Promise.resolve();
    },
  });
  expect(closed).toBe(true);
});

const dropped: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(dropped.splice(0).map((drop) => drop()));
});

async function database(): Promise<string> {
  const made = await freshDatabase();
  dropped.push(made.drop);
  return made.url;
}

function options(url: string, more: Partial<RunnerOptions> = {}): RunnerOptions {
  return {
    url,
    environment: "test",
    framework: readMigrations(FRAMEWORK, "framework"),
    project: readMigrations(folderOf({}), "project"),
    waitSeconds: 5,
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

describe.skipIf(verdict !== "run")("what the runner does when the database will not", () => {
  test(
    "a role that may open one connection cannot be probed, and is told so",
    async () => {
      // The probe needs two connections at once, which is the whole of how it tells a
      // direct path from a pool. A role held to one cannot answer it, and that is a
      // database this runner cannot work through — not a pool, and not a silence.
      const url = await database();
      const role = `one_at_a_time_${process.pid}`;
      await ask(url, `create role ${role} login password 'x' connection limit 1`);
      const admin = new URL(url);
      admin.username = role;
      admin.password = "x";

      expect(await codeOf(() => migrate(options(admin.toString())))).toBe("database_unavailable");

      await ask(url, `drop role ${role}`);
    },
    SLOW,
  );

  test(
    "a framework_migration that cannot be read at all is not read as an empty one",
    async () => {
      const url = await database();
      // A table of that name that raises when it is read. `to_regclass` finds it, and the
      // select then fails for a reason that is not a column out of place.
      await ask(
        url,
        `create function framework_migration_rows() returns table(
           source text, number integer, name text, sha256 text, state text)
         language plpgsql as $$ begin raise exception 'this one refuses to be read'; end $$`,
      );
      await ask(url, "create view framework_migration as select * from framework_migration_rows()");

      const code = await codeOf(() => migrate(options(url)));
      // Not swallowed into "there is nothing applied yet", which is what would have
      // applied every file again over a database that already holds them.
      expect(code).not.toBe("nothing was refused");
      expect(code).toContain("refuses to be read");
    },
    SLOW,
  );

  test(
    "a row of the ledger the database refuses stops the file, and says which file",
    async () => {
      // The ledger holds a name of up to 100 characters, and the database is the last
      // word on that. A file whose name is longer fails on the row, before its SQL runs.
      const long = `0001_${"a".repeat(120)}.sql`;
      const url = await database();
      const dir = folderOf({ [long]: "create table far_too_long (id integer);" });

      expect(
        await codeOf(() => migrate(options(url, { project: readMigrations(dir, "project") }))),
      ).toBe("migration_failed");
      expect(await tablesOf(url)).not.toContain("far_too_long");
    },
    SLOW,
  );

  test(
    "the same, for a file that runs alone, whose row is committed on its own",
    async () => {
      const long = `0001_${"b".repeat(120)}.sql`;
      const url = await database();
      const dir = folderOf({
        [long]: "-- no-transaction\ncreate table far_too_long_alone (id integer);",
      });

      expect(
        await codeOf(() => migrate(options(url, { project: readMigrations(dir, "project") }))),
      ).toBe("migration_failed");
      expect(await tablesOf(url)).not.toContain("far_too_long_alone");
    },
    SLOW,
  );

  test(
    "a ledger that will not be made is said, and is not mistaken for one that is already there",
    async () => {
      const url = await database();
      const broken = folderOf({ "0000_framework_migration.sql": "this is not SQL at all;" });

      expect(
        await codeOf(() =>
          migrate(options(url, { framework: readMigrations(broken, "framework") })),
        ),
      ).toBe("migration_failed");
      expect(await tablesOf(url)).toEqual([]);
    },
    SLOW,
  );

  test(
    "the first file of the framework is the ledger, and a folder that starts elsewhere is refused",
    async () => {
      const url = await database();
      const wrong = folderOf({
        "0001_something_else.sql": "create table something_else (id int);",
      });

      expect(
        await codeOf(() =>
          migrate(options(url, { framework: readMigrations(wrong, "framework") })),
        ),
      ).toBe("migration_ledger_missing");
      expect(await tablesOf(url)).toEqual([]);
      // Refused before anything was opened: no connection of this run is still there to
      // be cut when the database goes away.
      const open = await ask<{ n: string }>(
        url,
        "select count(*) as n from pg_stat_activity where datname = current_database()",
      );
      expect(open[0]?.n).toBe("1");
    },
    SLOW,
  );

  test(
    "a migration that writes another environment is caught after it ran, and said",
    async () => {
      // The name is written and read back, and a project migration that wrote one of its
      // own would otherwise leave the database saying it is something nobody asked for.
      const url = await database();
      const dir = folderOf({
        "0001_renames_the_environment.sql":
          `insert into framework_environment (one_row, name) values (true, 'somewhere_else')\n` +
          `on conflict (one_row) do update set name = 'somewhere_else';`,
      });

      expect(
        await codeOf(() => migrate(options(url, { project: readMigrations(dir, "project") }))),
      ).toBe("environment_mismatch");
      expect(await ask<{ name: string }>(url, "select name from framework_environment")).toEqual([
        { name: "somewhere_else" },
      ]);
    },
    SLOW,
  );

  test(
    "readState closes what it opened, even when there is nothing to read",
    async () => {
      const url = await database();
      const before = await ask<{ n: string }>(
        url,
        "select count(*) as n from pg_stat_activity where datname = current_database()",
      );
      await readState(options(url, { plan: true }));
      const after = await ask<{ n: string }>(
        url,
        "select count(*) as n from pg_stat_activity where datname = current_database()",
      );
      expect(after[0]?.n).toBe(before[0]?.n);
    },
    SLOW,
  );

  test(
    "a user that was named and never made is refused by name, before any permission",
    async () => {
      // `users.sql` makes the four users, once for each environment, **before the first
      // migration**. Named and not made, the runner used to write the three names into
      // `framework_setting` and carry on; the failure then landed in a migration of the
      // project, at whichever `framework_protect` came first, as a line of the driver
      // about a role nobody had mentioned in that file.
      const url = await database();

      expect(
        await codeOf(() =>
          migrate(
            options(url, {
              users: {
                mode: "apart",
                app: "nobody_app",
                framework: "nobody_fw",
                across: "nobody_across",
              },
            }),
          ),
        ),
      ).toBe("database_users_missing");
    },
    SLOW,
  );
});
