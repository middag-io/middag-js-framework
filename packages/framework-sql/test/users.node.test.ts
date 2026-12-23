/**
 * `users.sql`, run by psql against a real Postgres.
 *
 * The administrator of the test is **not** a superuser: it has `CREATEROLE` and `CREATEDB`,
 * which is what a managed database gives. A superuser would pass every check here without
 * meaning anything, because a superuser ignores the rules this file is about.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

// Not this file's own doing: the suite grew with the tests of the runner of migrations,
// and a test here that makes roles against a real Postgres no longer fits in the five
// seconds a test is given by default. The limit is of the file, named once, so that a
// loaded machine does not read as a test that found something.
const SLOW = 60_000;
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });
import { Pool } from "pg";
import { verdictOn, whyItFailed } from "./support/needs.js";
import { DATABASE } from "./support/where.js";

const run = promisify(execFile);
const verdict = verdictOn(DATABASE !== undefined, process.env["CI"] === "true");

test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

/** Names of this file alone, so two test files on one server do not meet. */
const NAME = "fw_users";
const USERS = ["app", "framework", "across", "owner"].map((one) => `${NAME}_${one}`);
const ADMIN = `${NAME}_admin`;
const STRANGER = `${NAME}_stranger`;
const LOOSE_ADMIN = `${NAME}_loose`;
const PASSWORD = "only-of-the-test";

function addressOf(user: string, database: string): string {
  const was = new URL(DATABASE ?? "postgres://nobody@127.0.0.1:1/none");
  was.username = user;
  was.password = PASSWORD;
  was.pathname = `/${database}`;
  return was.toString();
}

/** What psql said, whether it ended well or not. */
async function psql(address: string, args: readonly string[] = []): Promise<string> {
  try {
    const done = await run("psql", [address, "-f", "packages/framework-sql/users.sql", ...args]);
    return `${done.stdout}${done.stderr}`;
  } catch (error) {
    const said = error as { stdout?: string; stderr?: string };
    return `${said.stdout ?? ""}${said.stderr ?? ""}`;
  }
}

describe.skipIf(verdict !== "run")("users.sql", () => {
  const server = new Pool({ connectionString: DATABASE });
  server.on("error", () => undefined);

  async function tidy(): Promise<void> {
    // `with (force)` because a connection left open by a pool that has not been
    // closed yet makes a plain drop wait and then fail, which under load it does.
    await server.query(`drop database if exists ${NAME} with (force)`);
    for (const one of [...USERS, ADMIN, STRANGER, LOOSE_ADMIN]) {
      await server.query(`drop role if exists ${one}`);
    }
  }

  beforeAll(async () => {
    await tidy();
    // Not a superuser: what a managed database hands out.
    await server.query(
      `create role ${ADMIN} login password '${PASSWORD}' createrole createdb nobypassrls`,
    );
    await server.query(`create database ${NAME} owner ${ADMIN}`);
    await server.query(`create role ${STRANGER} login password '${PASSWORD}' createrole`);
    await server.query(`grant connect on database ${NAME} to ${STRANGER}`);
    // An administrator that itself bypasses row-level security, which is what several
    // managed databases hand out. What it makes must not inherit the habit.
    await server.query(
      `create role ${LOOSE_ADMIN} login password '${PASSWORD}' createrole createdb bypassrls`,
    );
  });

  afterAll(async () => {
    await tidy();
    await server.end();
  });

  const named = USERS.flatMap((one, index) => [
    "-v",
    `${["app", "framework", "across", "owner"][index]}=${one}`,
  ]);

  async function asAdmin(): Promise<string> {
    return psql(addressOf(ADMIN, NAME), named);
  }

  test("it makes the four users, and nobody connects by being nobody", async () => {
    expect(await asAdmin()).toContain("the four users are there");

    const made = await server.query<{ rolname: string; rolbypassrls: boolean }>(
      "select rolname, rolbypassrls from pg_roles where rolname = any($1) order by rolname",
      [USERS],
    );
    expect(made.rows.map((one) => one.rolname)).toEqual([...USERS].sort());
    // Written, and never assumed: in a managed database the administrator often has it.
    expect(made.rows.every((one) => !one.rolbypassrls)).toBe(true);

    const open = await server.query<{ still: boolean }>(
      `select has_database_privilege('public', '${NAME}', 'connect') as still`,
    );
    expect(open.rows[0]?.still).toBe(false);
  });

  test("running it again changes nothing and still ends well", async () => {
    expect(await asAdmin()).toContain("the four users are there");
    expect(await asAdmin()).toContain("the four users are there");
  });

  test("somebody who does not own the database is stopped", async () => {
    // For anybody but the owner, taking `connect` from `public` is only a warning of
    // Postgres and everybody goes on connecting. Without this check the script would end
    // green and leave the database open, which is the worst of the three ways it can go.
    const said = await psql(addressOf(STRANGER, NAME), named);
    expect(said).toContain("does not own it");
    expect(said).not.toContain("the four users are there");
  });

  test("a user that bypasses row-level security stops the second run", async () => {
    await server.query(`alter role ${USERS[0]} bypassrls`);
    try {
      const said = await asAdmin();
      expect(said).toContain("bypass row-level security");
      expect(said).toContain(USERS[0]);
      expect(said).not.toContain("the four users are there");
    } finally {
      await server.query(`alter role ${USERS[0]} nobypassrls`);
    }
  });

  test("a user inside a role somebody else made stops it too", async () => {
    // `pg_monitor` and the like read what that role reads. A managed database hands them
    // out without being asked, so a user of ours inside one is a hole with a name.
    await server.query(`grant pg_monitor to ${USERS[0]}`);
    try {
      const said = await asAdmin();
      expect(said).toContain("belongs to another role");
      expect(said).toContain("pg_monitor");
    } finally {
      await server.query(`revoke pg_monitor from ${USERS[0]}`);
    }
  });

  test("and after each of those is undone, it passes again", async () => {
    expect(await asAdmin()).toContain("the four users are there");
  });

  test("each of the four connects, once it has been given a password", async () => {
    // `users.sql` makes no password: the `README.md` has the administrator set one with
    // `\password`, which puts it in no file, no history and no log of the server. This is
    // that step, and then the connection it is for.
    //
    // It is also what proves the `grant` after the `revoke`: taking `connect` from
    // `public` takes it from everybody, the four included, and without the grant this file
    // would leave behind a database nobody can reach.
    for (const one of USERS) {
      await server.query(`alter role ${one} password '${PASSWORD}'`);
      const theirs = new Pool({ connectionString: addressOf(one, NAME) });
      // `drop database ... with (force)` ends connections from the other side, and one
      // that is still closing when that happens emits `57P01` with nobody listening —
      // which takes the process down. The client of this package guards its own pool the
      // same way, and for the same reason.
      theirs.on("error", () => undefined);
      try {
        const said = await theirs.query<{ who: string }>("select current_user as who");
        expect(said.rows[0]?.who).toBe(one);
      } finally {
        await theirs.end();
      }
    }
  });

  test("an administrator that bypasses row-level security does not pass the habit on", async () => {
    // The four are made `nobypassrls` in writing. Left to the default, a role made by an
    // administrator that has it can end up with it, and then the second barrier of
    // middag-io/middag-js-framework#17 is a decoration that still reports green.
    await server.query(`drop database ${NAME} with (force)`);
    for (const one of USERS) await server.query(`drop role if exists ${one}`);
    await server.query(`create database ${NAME} owner ${LOOSE_ADMIN}`);

    expect(await psql(addressOf(LOOSE_ADMIN, NAME), named)).toContain("the four users are there");

    const made = await server.query<{ rolname: string; rolbypassrls: boolean }>(
      "select rolname, rolbypassrls from pg_roles where rolname = any($1)",
      [USERS],
    );
    expect(made.rows).toHaveLength(USERS.length);
    expect(made.rows.filter((one) => one.rolbypassrls)).toEqual([]);
  });
});
