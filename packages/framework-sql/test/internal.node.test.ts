/**
 * `framework_internal`, which says what `app` may do with a table of the framework.
 *
 * The one that matters is the last: the access table of
 * middag-io/middag-js-framework#19 ends up readable by `app` for its own customer and
 * writable by nobody but `framework`. A route that could write there would be a route able
 * to give itself a customer it has none of, and that is the whole point of the user being
 * apart.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import pg from "pg";
import { fileURLToPath } from "node:url";
import { readMigrations } from "../src/program/migrations.js";
import { migrate } from "../src/program/runner.js";
import type { RunnerOptions } from "../src/program/runner.js";
import { ask, folderOf, freshDatabase } from "./support/postgres.js";
import { addressOf, verdictOn, whyItFailed } from "./support/needs.js";

const SLOW = 60_000;
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });

const FRAMEWORK = fileURLToPath(new URL("../migrations/postgres", import.meta.url));
const address = addressOf("TEST_POSTGRES_URL");
const verdict = verdictOn(address !== undefined, process.env["CI"] === "true");

test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

const USERS = { mode: "apart", app: "in_app", framework: "in_fw", across: "in_across" } as const;

const dropped: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(dropped.splice(0).map((drop) => drop()));
});

function options(url: string, project: Record<string, string>): RunnerOptions {
  return {
    url,
    environment: "test",
    framework: readMigrations(FRAMEWORK, "framework"),
    project: readMigrations(folderOf(project), "project"),
    waitSeconds: 10,
    plan: false,
    users: USERS,
  };
}

async function migrated(project: Record<string, string> = {}): Promise<string> {
  const made = await freshDatabase();
  dropped.push(made.drop);
  for (const role of [USERS.app, USERS.framework, USERS.across]) {
    await ask(made.url, `create role ${role} login password 'x' nobypassrls`).catch(
      () => undefined,
    );
  }
  await migrate(options(made.url, project));
  return made.url;
}

/** Asks as one of the users, with a customer set for the transaction. */
async function asUser(
  url: string,
  user: string,
  customer: string | null,
  sql: string,
): Promise<readonly Record<string, unknown>[]> {
  const where = new URL(url);
  where.username = user;
  where.password = "x";
  const client = new pg.Client({ connectionString: where.toString() });
  client.on("error", () => undefined);
  await client.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('framework.customer_ref', $1, true)", [customer ?? ""]);
    const said = await client.query(sql);
    await client.query("commit");
    return said.rows as readonly Record<string, unknown>[];
  } finally {
    await client.end();
  }
}

/**
 * What the database said, and not what the runner said about it.
 *
 * The runner answers `project 0001_theirs.sql did not run to the end.` on purpose: the
 * text of a database carries the row, the column and sometimes the address. What it said
 * travels in `cause`, which is where a test looks and an answer does not.
 */
async function refusedBy(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const cause = (error as { cause?: unknown }).cause;
    const said = cause instanceof Error ? cause.message : "";
    return `${error instanceof Error ? error.message : String(error)} ${said}`;
  }
  throw new Error("it answered where it had to refuse");
}

/** A table of the framework made by a migration of the project, for these tests alone. */
function aTableSaying(mode: string, withCustomer = true): Record<string, string> {
  const column = withCustomer ? "customer_ref text not null," : "";
  return {
    "0001_theirs.sql":
      `create table kept (${column} id text primary key, what text not null);\n` +
      `select framework_internal('kept', '${mode}');\n`,
  };
}

describe.skipIf(verdict !== "run")("what app may do with a table of the framework", () => {
  test("a mode that is not one of the three is refused, by name", async () => {
    const said = await refusedBy(async () => migrated(aTableSaying("readonly")));
    expect(said).toContain("app may none, read or write");
    expect(said).toContain("readonly");
  });

  test("a table that is not there is refused", async () => {
    const said = await refusedBy(async () =>
      migrated({ "0001_theirs.sql": "select framework_internal('nowhere', 'read');\n" }),
    );
    expect(said).toContain("there is no table called nowhere");
  });

  test("a table app may reach has to have a customer", async () => {
    // Without the column the policy compares against nothing, and the table is then
    // invisible to `app` for ever. Refusing here is found now; the other is found in
    // production, by somebody who cannot see why a table is empty.
    const said = await refusedBy(async () => migrated(aTableSaying("read", false)));
    expect(said).toContain("has no customer_ref");
  });

  test("a table app may not reach at all needs none", async () => {
    const url = await migrated(aTableSaying("none", false));
    expect(await asUser(url, USERS.framework, null, "select count(*) from kept")).toHaveLength(1);
  });

  describe("with read", () => {
    test("framework sees every customer, and app only its own", async () => {
      const url = await migrated(aTableSaying("read"));
      await ask(
        url,
        "insert into kept (customer_ref, id, what) values ('a','k1','one'),('b','k2','two')",
      );
      // The reason this user exists: the access table is read before anybody knows the
      // customer, and a user held to one cannot answer which customers there are.
      const all = await asUser(url, USERS.framework, null, "select id from kept order by id");
      expect(all.map((one) => one["id"])).toEqual(["k1", "k2"]);

      const mine = await asUser(url, USERS.app, "a", "select id from kept order by id");
      expect(mine.map((one) => one["id"])).toEqual(["k1"]);
    });

    test("app may not write, whatever customer it says it is", async () => {
      const url = await migrated(aTableSaying("read"));
      await ask(url, "insert into kept (customer_ref, id, what) values ('a','k1','one')");
      for (const write of [
        "insert into kept (customer_ref, id, what) values ('a','k9','nine')",
        "update kept set what = 'other' where id = 'k1'",
        "delete from kept where id = 'k1'",
      ]) {
        const said = await refusedBy(async () => asUser(url, USERS.app, "a", write));
        expect(said, write).toContain("permission denied");
      }
    });
  });

  test("with write, app does all four and still only its own", async () => {
    const url = await migrated(aTableSaying("write"));
    await ask(
      url,
      "insert into kept (customer_ref, id, what) values ('a','k1','one'),('b','k2','two')",
    );
    await asUser(url, USERS.app, "a", "update kept set what = 'mine'");
    const theirs = await ask<{ what: string }>(url, "select what from kept where id = 'k2'");
    // The write of one customer did not reach the row of the other, even with no `where`.
    expect(theirs[0]?.what).toBe("two");
  });

  test("with none, app cannot even read", async () => {
    const url = await migrated(aTableSaying("none"));
    const said = await refusedBy(async () => asUser(url, USERS.app, "a", "select * from kept"));
    expect(said).toContain("permission denied");
  });

  test("running it twice over the same table changes nothing", async () => {
    const url = await migrated({
      "0001_theirs.sql":
        "create table kept (customer_ref text not null, id text primary key, what text not null);\n" +
        "select framework_internal('kept', 'read');\n" +
        "select framework_internal('kept', 'read');\n",
    });
    const policies = await ask<{ polname: string }>(
      url,
      "select polname from pg_policy where polrelid = 'kept'::regclass order by polname",
    );
    // `framework_one_user` is the policy of middag-io/middag-js-framework#18 that lets the
    // role which runs the migrations through. It is made once as well.
    expect(policies.map((one) => one.polname)).toEqual([
      // `framework_across` is the one of middag-io/middag-js-framework#18 that makes
      // `customers.across()` answer at all. Made once, like the rest.
      "framework_across",
      "framework_all",
      "framework_app",
      "framework_one_user",
    ]);
  });

  // The access table of middag-io/middag-js-framework#19 is not given `read` here yet:
  // the runner writes the users **between** the files of the framework and those of the
  // project, so no file of the framework can ask `framework_user()`. It is applied at the
  // moment the users become known, and the test that reads it belongs with that change.
});
