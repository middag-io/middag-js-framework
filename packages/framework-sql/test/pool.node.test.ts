/**
 * The address, before anything is applied. A pool that hands the session of one client to
 * the next gives two runners the same lock, and this is where that address is refused.
 *
 * The three calibrations below are one test each, and the one that matters as much as the
 * refusal is the PgBouncer in `session` mode that is **accepted**: without it, a runner
 * that refused every PgBouncer — or every address at all — would pass just the same.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { isAppError } from "@middag-io/framework";
import pg from "pg";
import { readMigrations } from "../src/program/migrations.js";
import { LOCK, migrate, reachesPostgresItself } from "../src/program/runner.js";
import { folderOf, freshDatabase, hasDocker, pgBouncer, tablesOf } from "./support/postgres.js";
import { addressOf, verdictOn, whyItFailed } from "./support/needs.js";
import { fileURLToPath } from "node:url";

/** Starting a pool and waiting for it to answer takes longer than a test is given. */
const SLOW = 120_000;

// Every test here opens a database of its own and talks to a real Postgres, and the suite
// runs many files at once. The limit is of the file, named once, so that a slow machine
// does not turn into a test that seems to have found something.
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });

const FRAMEWORK = fileURLToPath(new URL("../migrations/postgres", import.meta.url));

const address = addressOf("TEST_POSTGRES_URL");
const verdict = verdictOn(address !== undefined, process.env["CI"] === "true");
const docker = hasDocker();
const inCI = process.env["CI"] === "true";

// Asked by the file, because only the file knows it was collected.
test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

// And a docker, because what this file has to prove is what a real pool does to a
// session, and nothing written here could stand in for that.
test("in CI there is a docker to start a pool with", () => {
  expect(
    inCI && !docker
      ? "there is no docker here, and the pool this file needs cannot be started"
      : "there is one",
  ).toBe("there is one");
});

const stopped: (() => void)[] = [];
const dropped: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const stop of stopped.splice(0)) stop();
  await Promise.all(dropped.splice(0).map((drop) => drop()));
});

async function database(): Promise<string> {
  const made = await freshDatabase();
  dropped.push(made.drop);
  return made.url;
}

async function through(mode: "transaction" | "session", database: string): Promise<string> {
  const pool = await pgBouncer(mode);
  stopped.push(pool.stop);
  const url = new URL(pool.url);
  url.pathname = new URL(database).pathname;
  return url.toString();
}

describe.skipIf(verdict !== "run" || !docker)("the address of the runner", () => {
  test(
    "Postgres itself is reached, and accepted",
    async () => {
      expect(await reachesPostgresItself(address as string)).toBe(true);
    },
    SLOW,
  );

  test(
    "a PgBouncer in transaction mode is refused, with the pool empty and nobody else in it",
    async () => {
      // Nothing ran through this pool before the probe: one client, one connection to make,
      // and that is the shape that hides the problem, because a client alone in a pool is
      // handed the same session every time it asks.
      const url = await database();
      const pooled = await through("transaction", url);

      expect(await reachesPostgresItself(pooled)).toBe(false);

      const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint);" });
      let code = "";
      try {
        await migrate({
          url: pooled,
          environment: "test",
          framework: readMigrations(FRAMEWORK, "framework"),
          project: readMigrations(dir, "project"),
          waitSeconds: 1,
          plan: false,
        });
      } catch (cause) {
        code = isAppError(cause) ? cause.code : String(cause);
      }
      expect(code).toBe("migration_pool_refused");
      // Refused before the first file: the database is as empty as it was.
      expect(await tablesOf(url)).toEqual([]);
    },
    SLOW,
  );

  test(
    "a PgBouncer in session mode keeps the session, and is accepted",
    async () => {
      const url = await database();
      const pooled = await through("session", url);

      expect(await reachesPostgresItself(pooled)).toBe(true);

      const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint);" });
      const report = await migrate({
        url: pooled,
        environment: "test",
        framework: readMigrations(FRAMEWORK, "framework"),
        project: readMigrations(dir, "project"),
        waitSeconds: 10,
        plan: false,
      });
      expect(report.applied).toHaveLength(3);
      expect(await tablesOf(url)).toContain("customer");
    },
    SLOW,
  );

  test(
    "behind a pool of transactions the lock is no guard at all, which is why the address is",
    async () => {
      // This is the measurement the refusal rests on, kept as a test so that nobody takes
      // the check before each file for a second guard and deletes the first.
      //
      // Two clients, one connection to the server underneath. Both are granted the lock —
      // the second is the same session asking again, and the lock is reentrant — and the
      // check that the lock is still ours answers true to both, because both are that one
      // backend. A runner would believe it is alone while another one applies files.
      const url = await database();
      const pooled = await through("transaction", url);

      const one = new pg.Client({ connectionString: pooled });
      const other = new pg.Client({ connectionString: pooled });
      await one.connect();
      await other.connect();
      try {
        const take = "select pg_try_advisory_lock($1::int, $2::int) as ok";
        const mine =
          `select count(*)::int as held from pg_locks where locktype = 'advisory'` +
          ` and classid = $1 and objid = $2 and pid = pg_backend_pid() and granted`;
        const key = [LOCK.classid, LOCK.objid];

        expect((await one.query<{ ok: boolean }>(take, key)).rows[0]?.ok).toBe(true);
        expect((await other.query<{ ok: boolean }>(take, key)).rows[0]?.ok).toBe(true);
        expect((await one.query<{ held: number }>(mine, key)).rows[0]?.held).toBe(1);
        expect((await other.query<{ held: number }>(mine, key)).rows[0]?.held).toBe(1);

        const backends = new pg.Client({ connectionString: url });
        await backends.connect();
        const rows = await backends.query<{ pid: number }>(
          // Of this database: an advisory lock belongs to the database it was taken in,
          // and another test running beside this one holds the same key in its own.
          `select pid from pg_locks
            where locktype = 'advisory' and classid = $1 and objid = $2
              and database = (select oid from pg_database where datname = current_database())`,
          key,
        );
        await backends.end();
        // One row: two clients, and underneath them one session.
        expect(rows.rows).toHaveLength(1);
      } finally {
        await one.end();
        await other.end();
      }
    },
    SLOW,
  );
});
