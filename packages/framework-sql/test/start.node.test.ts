/**
 * The two lists of refusals as one answer.
 *
 * The join is what a deploy reads: a user that reaches past the policies and a table with
 * none are the same failure from two sides, and fixing one to meet the other is how a
 * morning goes. So both are asked at once and both come back at once.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import pg from "pg";
import { fileURLToPath } from "node:url";
import {
  refuseTheStart,
  THE_LOOSE_ROLES,
  whatStopsTheStart,
  whatTheStartReads,
} from "../src/start.js";
import type { StartFinding } from "../src/start.js";
import { readMigrations } from "../src/program/migrations.js";
import { migrate } from "../src/program/runner.js";
import { ask, folderOf, freshDatabase } from "./support/postgres.js";
import { addressOf, verdictOn, whyItFailed } from "./support/needs.js";

const SLOW = 60_000;
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });

const FRAMEWORK = fileURLToPath(new URL("../migrations/postgres", import.meta.url));
const APP = `start_app_${process.pid}`;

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

/** A database with the framework applied, one protected table, and whatever else. */
async function given(project: Record<string, string> = {}): Promise<string> {
  const made = await freshDatabase();
  dropped.push(made.drop);
  await ask(made.url, `create role ${APP} login password 'x' nobypassrls`).catch(() => undefined);
  await migrate({
    url: made.url,
    environment: "test",
    framework: readMigrations(FRAMEWORK, "framework"),
    project: readMigrations(
      folderOf({
        "0001_invoice.sql":
          "create table invoice (customer_ref text not null, id text not null,\n" +
          "  primary key (customer_ref, id));\nselect framework_protect('invoice');",
        ...project,
      }),
      "project",
    ),
    waitSeconds: 10,
    plan: false,
    users: { mode: "same_user", app: APP, framework: APP, across: APP },
  });
  await ask(made.url, `grant usage on schema public to ${APP}`);
  const asTheService = new URL(made.url);
  asTheService.username = APP;
  asTheService.password = "x";
  return asTheService.toString();
}

/** What the start would say, asked over one address. */
async function wouldSay(url: string, definerFunctions: readonly string[] = []) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const asks = async <Row>(sql: string): Promise<readonly Row[]> =>
      (await client.query(sql)).rows as readonly Row[];
    const read = await whatTheStartReads([asks], asks);
    return whatStopsTheStart(read, "same_user", {
      withoutCustomer: [],
      definerFunctions,
    });
  } finally {
    await client.end();
  }
}

describe.skipIf(verdict !== "run")("what stops the start", () => {
  test("a user of its own over a protected database is stopped by nothing", async () => {
    // The calibration. A reader that refused everything would pass every test below, and
    // this is the only one that would catch it.
    //
    // `framework_customer_access` has no policy yet, and is **not** a finding here: this
    // user cannot read it. A table it cannot reach is not a hole of its own, and refusing
    // to start over one would be answering for a neighbour's tables.
    expect(await wouldSay(await given())).toEqual([]);
  });

  test("a superuser is stopped before any table is looked at", async () => {
    // Every finding about a table is beside the point when the user ignores the policies.
    const made = await freshDatabase();
    dropped.push(made.drop);
    const found = await wouldSay(made.url);

    expect(found.every((one) => one.code === "database_user_unsafe")).toBe(true);
    expect(found.map((one) => one.says)).toContain(
      "is a superuser, and a superuser ignores every policy",
    );
    // The users come first, which is the order a person reads them in.
    expect(found[0]?.code).toBe("database_user_unsafe");
  });

  test("the two lists arrive together, and neither hides the other", async () => {
    const url = await given({
      // Granted on purpose: what this user cannot read is not what stops it, so a table
      // meant to be a finding has to be one it can reach.
      "0002_forgotten.sql":
        "create table forgotten (customer_ref text not null, id text not null);\n" +
        `grant select on forgotten to ${APP};`,
      "0003_peek.sql":
        "create function peek() returns setof invoice language sql security definer as $$ select * from invoice $$;",
    });

    const found = await wouldSay(url);
    const codes = [...new Set(found.map((one) => one.code))].sort();

    expect(codes).toEqual(["function_unprotected", "table_unprotected"]);
    expect(found.map((one) => one.about)).toContain("public.forgotten");
    expect(found.map((one) => one.about)).toContain("public.peek");
  });

  test("a function the project read is not a finding", async () => {
    const url = await given({
      "0003_peek.sql":
        "create function peek() returns setof invoice language sql security definer as $$ select * from invoice $$;",
    });

    expect((await wouldSay(url, ["public.peek"])).map((one) => one.about)).not.toContain(
      "public.peek",
    );
  });

  test("the loose roles are read as the service sees them", async () => {
    const url = await given();
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    const rows = (await client.query(THE_LOOSE_ROLES)).rows as {
      name: string;
      superuser: boolean;
    }[];
    await client.end();

    // There is at least one, and the one that made this database is among them.
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((one) => one.superuser)).toBe(true);
  });

  test("a role that is not a superuser and still reaches past the policies is said", async () => {
    // The one a managed database hands out without being asked: no superuser, and
    // `BYPASSRLS` all the same. The service belongs to it, which is the whole of the
    // barrier gone, and nothing about the tables would show it.
    const url = await given();
    const loose = `loose_${process.pid}`;
    const admin = new URL(url);
    admin.username = "postgres";
    admin.password = "test";
    await ask(admin.toString(), `create role ${loose} nosuperuser bypassrls`).catch(
      () => undefined,
    );
    await ask(admin.toString(), `grant ${loose} to ${APP}`);

    const found = await wouldSay(url);

    expect(found.map((one) => one.says)).toContain(
      `belongs to ${loose}, which has BYPASSRLS or REPLICATION`,
    );

    await ask(admin.toString(), `revoke ${loose} from ${APP}`);
    await ask(admin.toString(), `drop role ${loose}`);
  });

  test("the refusal carries every finding, and says no address", async () => {
    const made = await freshDatabase();
    dropped.push(made.drop);
    const found = await wouldSay(made.url);

    const error = refuseTheStart(found as [StartFinding, ...StartFinding[]]);
    expect(error.kind).toBe("not_configured");
    expect(error.code).toBe("database_user_unsafe");
    for (const one of found) expect(error.message).toContain(one.says);
    // The address carries a password, and this message is read in a log.
    expect(error.message).not.toContain("postgres://");
    expect(error.message).not.toContain("test@");
  });
});
