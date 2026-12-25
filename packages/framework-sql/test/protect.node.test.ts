/**
 * The two functions a migration of the project calls, and the users they read.
 *
 * The test that matters most is the last one: what `framework_protect()` makes has to be a
 * database that `protection.ts` approves. If the framework refuses its own output, every
 * other test here is beside the point.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { isAppError } from "@middag-io/framework";
import pg from "pg";
import { fileURLToPath } from "node:url";
import { readMigrations } from "../src/program/migrations.js";
import { migrate } from "../src/program/runner.js";
import type { RunnerOptions } from "../src/program/runner.js";
import {
  THE_DEFINER_FUNCTIONS,
  THE_POLICIES,
  THE_REFERENCES,
  THE_RELATIONS,
  whatIsWrongWithTheDatabase,
} from "../src/protection.js";
import type { DefinerFunction, Policy, Reference, Relation } from "../src/protection.js";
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

const dropped: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(dropped.splice(0).map((drop) => drop()));
});

const USERS = { mode: "apart", app: "svc_app", framework: "svc_fw", across: "svc_across" } as const;

function options(url: string, more: Partial<RunnerOptions> = {}): RunnerOptions {
  return {
    url,
    environment: "test",
    framework: readMigrations(FRAMEWORK, "framework"),
    project: readMigrations(folderOf({}), "project"),
    waitSeconds: 10,
    plan: false,
    users: USERS,
    ...more,
  };
}

/** A database with the framework applied, the users written, and whatever else is asked. */
async function migrated(project: Record<string, string> = {}): Promise<string> {
  const made = await freshDatabase();
  dropped.push(made.drop);
  for (const role of [USERS.app, USERS.framework, USERS.across]) {
    await ask(made.url, `create role ${role} login password 'x' nobypassrls`).catch(
      () => undefined,
    );
  }
  await migrate(options(made.url, { project: readMigrations(folderOf(project), "project") }));
  return made.url;
}

async function codeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (cause) {
    return isAppError(cause) ? cause.code : `not an AppError: ${String(cause)}`;
  }
  return "nothing was refused";
}

/** What the database says about one thing, as a text, for a short assertion. */
async function says(url: string, sql: string): Promise<string> {
  const rows = await ask<{ said: string }>(url, sql);
  return String(rows[0]?.said);
}

describe.skipIf(verdict !== "run")("framework_protect and framework_share", () => {
  test("a table of a customer ends with row-level security on, forced, and one policy", async () => {
    const url = await migrated({
      "0001_invoice.sql":
        "create table invoice (customer_ref text not null, id bigserial, total int not null);\n" +
        "select framework_protect('invoice');",
    });

    expect(
      await says(
        url,
        `select c.relrowsecurity || ' ' || c.relforcerowsecurity || ' ' ||
                (select count(*) from pg_policy p where p.polrelid = c.oid) as said
           from pg_class c where c.oid = 'invoice'::regclass`,
      ),
      // Two policies: the one of the customer, and `framework_one_user` of
      // middag-io/middag-js-framework#18, which lets through the role that runs the
      // migrations and nobody else.
      // Three: the one of the customer, `framework_one_user` of
      // middag-io/middag-js-framework#18, and `framework_across`, which is what makes
      // `customers.across()` answer anything on this table.
    ).toBe("true true 3");

    // What the service may do with it, and with the sequence the `bigserial` made.
    expect(
      await says(
        url,
        `select has_table_privilege('${USERS.app}', 'invoice', 'select') || ' ' ||
                has_table_privilege('${USERS.app}', 'invoice', 'insert') || ' ' ||
                has_table_privilege('${USERS.app}', 'invoice', 'delete') || ' ' ||
                has_sequence_privilege('${USERS.app}', 'invoice_id_seq', 'usage') as said`,
      ),
    ).toBe("true true true true");
  });

  test("called again it changes nothing, and finds a sequence made since", async () => {
    const url = await migrated({
      "0001_invoice.sql":
        "create table invoice (customer_ref text not null, id bigserial);\n" +
        "select framework_protect('invoice');",
    });
    await ask(url, "alter table invoice add column line_no serial");
    await ask(url, "select framework_protect('invoice')");

    expect(
      await says(
        url,
        "select count(*)::text as said from pg_policy where polrelid='invoice'::regclass",
      ),
    ).toBe("3");
    expect(
      await says(
        url,
        `select has_sequence_privilege('${USERS.app}', 'invoice_line_no_seq', 'usage')::text as said`,
      ),
    ).toBe("true");
  });

  test("a table that is not one of a customer is refused, and says why", async () => {
    const url = await migrated();
    for (const [sql, what] of [
      ["create table no_column (id int); select framework_protect('no_column')", "no customer_ref"],
      [
        "create table nullable (customer_ref text, id int); select framework_protect('nullable')",
        "no customer_ref",
      ],
      ["select framework_protect('nowhere')", "there is no table"],
    ] as const) {
      let said = "";
      try {
        await ask(url, sql);
      } catch (cause) {
        said = (cause as Error).message;
      }
      expect(said, sql).toContain(what);
    }
  });

  test("a shared table is read and not written, so nobody has to take writing back", async () => {
    const url = await migrated({
      "0001_currency.sql":
        "create table currency (code text primary key);\nselect framework_share('currency');",
    });

    expect(
      await says(
        url,
        `select has_table_privilege('${USERS.app}', 'currency', 'select') || ' ' ||
                has_table_privilege('${USERS.app}', 'currency', 'insert') as said`,
      ),
    ).toBe("true false");
  });

  test("the users are written once, and a name that changed is refused, not written over", async () => {
    const url = await migrated();

    expect(
      (
        await ask<{ key: string; value: string }>(
          url,
          "select key, value from framework_setting order by key",
        )
      ).map((row) => `${row.key}=${row.value}`),
    ).toEqual([
      `user_across=${USERS.across}`,
      `user_app=${USERS.app}`,
      `user_framework=${USERS.framework}`,
      "users=apart",
    ]);

    expect(
      await codeOf(() => migrate(options(url, { users: { ...USERS, app: "somebody_else" } }))),
    ).toBe("database_users_changed");
    // Not written over: the permissions already given are to the name that is there.
    expect(
      await says(url, "select value as said from framework_setting where key='user_app'"),
    ).toBe(USERS.app);
  });

  test("the users are there before a migration of the project reads them", async () => {
    // The order is the whole of it: `framework_setting` is made by a file of the framework
    // and read by a file of the project, so a run that wrote the users at the end would
    // write them after the first thing that needed them.
    const url = await migrated({
      "0001_invoice.sql":
        "create table invoice (customer_ref text not null, id text not null);\n" +
        "select framework_protect('invoice');",
    });
    expect(
      await says(
        url,
        "select count(*)::text as said from pg_policy where polrelid='invoice'::regclass",
      ),
      // Three: the one of the customer, the one that lets a migration through, and
      // `framework_across` of middag-io/middag-js-framework#18.
    ).toBe("3");
  });

  test("with no users written, nothing that grants a permission runs", async () => {
    // And it fails where it matters, with a message that says what to do, rather than
    // handing the permission to a name picked by default.
    const made = await freshDatabase();
    dropped.push(made.drop);
    await migrate(options(made.url, { users: undefined }));

    let said = "";
    try {
      await ask(made.url, "select framework_user('app')");
    } catch (cause) {
      said = (cause as Error).message;
    }
    expect(said).toContain("holds no user called app");
  });

  test("a database without framework_setting is left alone, and not half written", async () => {
    // A framework folder that stops before the file that makes the table. There is nowhere
    // to write the users, and writing them anyway is what would leave a database holding
    // half of a decision.
    const made = await freshDatabase();
    dropped.push(made.drop);
    const onlyTheLedger = readMigrations(FRAMEWORK, "framework").filter((file) => file.number < 3);

    await migrate(options(made.url, { framework: onlyTheLedger }));

    expect(await says(made.url, "select to_regclass('framework_setting') is null as said")).toBe(
      "true",
    );
  });

  test("what framework_protect makes is a database this framework starts over", async () => {
    // The loop that matters, and nothing is left: the access table of #19 is settled by
    // the runner the moment the users are known, and `framework_across` of #18 is on
    // every table. Read here as the owner, which sees every policy there is — including
    // the two that are made for another user and are invisible to the user of the routes.
    const url = await migrated({
      "0001_invoice.sql":
        "create table invoice (customer_ref text not null, id bigserial, total int not null);\n" +
        "select framework_protect('invoice');",
      "0002_currency.sql":
        "create table currency (code text primary key);\nselect framework_share('currency');",
    });

    const client = new pg.Client({ connectionString: url });
    await client.connect();
    const rows = async <Row extends pg.QueryResultRow>(sql: string): Promise<readonly Row[]> =>
      (await client.query<Row>(sql)).rows;
    const found = {
      relations: await rows<Relation>(THE_RELATIONS),
      policies: await rows<Policy>(THE_POLICIES),
      references: await rows<Reference>(THE_REFERENCES),
      functions: await rows<DefinerFunction>(THE_DEFINER_FUNCTIONS),
    };
    await client.end();

    const findings = whatIsWrongWithTheDatabase(found, {
      withoutCustomer: ["public.currency"],
      definerFunctions: [],
    });
    expect(findings.flatMap((one) => one.names)).toEqual([]);
  });
});
