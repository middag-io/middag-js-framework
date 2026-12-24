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
import { servedDatabase } from "./support/served.js";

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

/**
 * The same questions with the users really apart, which is the mode a project is told to
 * run in and the only one where there is a second user to ask anything of.
 */
async function wouldSayApart(
  served: Awaited<ReturnType<typeof servedDatabase>>,
  frameworkAt: string = served.framework,
) {
  const app = new pg.Client({ connectionString: served.app });
  const framework = new pg.Client({ connectionString: frameworkAt });
  await app.connect();
  await framework.connect();
  try {
    const asksOn =
      (client: pg.Client) =>
      async <Row>(sql: string): Promise<readonly Row[]> =>
        (await client.query(sql)).rows as readonly Row[];
    const ofTheApp = asksOn(app);
    const ofTheFramework = asksOn(framework);
    const read = await whatTheStartReads([ofTheApp, ofTheFramework], ofTheApp, ofTheFramework);
    return whatStopsTheStart(read, "users_apart", { withoutCustomer: [], definerFunctions: [] });
  } finally {
    await app.end();
    await framework.end();
  }
}

const THE_INVOICE = {
  "0001_invoice.sql":
    "create table invoice (customer_ref text not null, id text not null,\n" +
    "  primary key (customer_ref, id));\nselect framework_protect('invoice');\n",
};

describe.skipIf(verdict !== "run")("the users apart, and what makes them not apart", () => {
  test("the users really apart over a database the framework made are stopped by nothing", async () => {
    // The calibration again, and in the other mode: a reader that refused everything
    // would pass each of the three below without ever being right.
    const served = await servedDatabase(THE_INVOICE);
    dropped.push(served.drop);
    expect(await wouldSayApart(served)).toEqual([]);
  });

  test("one credential written twice is one barrier, and the start says so", async () => {
    // Not a thing either user's attributes can show: both are perfectly ordinary, and
    // what is wrong is that there is one of them. A store given the same address twice
    // answers `users_apart` in its health and has nothing of the kind.
    const served = await servedDatabase(THE_INVOICE);
    dropped.push(served.drop);

    const found = await wouldSayApart(served, served.app);

    expect(found.every((one) => one.code === "database_user_unsafe")).toBe(true);
    expect(found.map((one) => one.says).join("\n")).toContain(
      "one credential written twice is one barrier, not two",
    );
    // And the other half of the same mistake, said in the same answer: that second user
    // reaches `invoice`, because it is the first one.
    expect(found.map((one) => one.says).join("\n")).toContain(
      "reaches public.invoice, which is a table of the project",
    );
  });

  test("the user of the framework's own tables may not reach a table of the project", async () => {
    // That user is read before anybody knows the customer of the request — which is the
    // whole of what it is for — so a table of the project within its reach is every
    // customer's rows behind no filter and no policy.
    const served = await servedDatabase(THE_INVOICE);
    dropped.push(served.drop);
    await ask(served.admin, `grant select on invoice to ${served.users.framework}`);

    const found = await wouldSayApart(served);

    expect(found.map((one) => one.code)).toEqual(["database_user_unsafe"]);
    expect(found[0]?.about).toBe(served.users.framework);
    expect(found[0]?.says).toContain("reaches public.invoice, which is a table of the project");
  });

  test("a policy that opens a table whole, made for the user of the routes, is a stranger", async () => {
    // `framework_across` opens a table for the one credential a query over every customer
    // is held behind. Pointed at the user of the routes it is the barrier gone, and the
    // name is exactly what would make a check that read names wave it past.
    const served = await servedDatabase(THE_INVOICE);
    dropped.push(served.drop);
    await ask(served.admin, `alter policy framework_across on invoice to ${served.users.app}`);

    const found = await wouldSayApart(served);

    expect(found.map((one) => one.code)).toContain("policy_unknown");
    expect(found.map((one) => one.about)).toContain("public.invoice.framework_across");
  });

  /**
   * The same two names reached through a role the user belongs to, which is the only way
   * to ask what they say without the name of the user settling it first.
   *
   * A membership is how a provider hands out reach without anybody writing the user's
   * name anywhere, so it is the shape worth asking about.
   */
  async function throughARole(using: string, check: string | null) {
    const served = await servedDatabase(THE_INVOICE);
    dropped.push(served.drop);
    const group = `start_group_${process.pid}`;
    await ask(served.admin, `create role ${group} nologin`).catch(() => undefined);
    dropped.push(async () => {
      await ask(address as string, `drop role if exists ${group}`).catch(() => undefined);
    });
    await ask(served.admin, `grant ${group} to ${served.users.app}`);
    await ask(
      served.admin,
      `create policy framework_all on invoice to ${group} using (${using})` +
        (check === null ? "" : ` with check (${check})`),
    );
    return wouldSayApart(served);
  }

  test("one of those names over an expression that is not ours is a stranger too", async () => {
    // Read by what it says and never by its name alone, which is how `framework_one_user`
    // is read beside it: a policy of ours whose expression somebody changed is a stranger
    // wearing our name, and that is worse than a stranger.
    const found = await throughARole("id <> ''", "id <> ''");

    expect(found.map((one) => one.code)).toContain("policy_unknown");
    expect(found.map((one) => one.about)).toContain("public.invoice.framework_all");
  });

  test("and one with no `with check` reads with a rule and writes without one", async () => {
    // The half that is easy to miss: the rows it shows are the ones the rule allows, and
    // an insert of a row the rule would never show goes in all the same.
    const found = await throughARole("true", null);

    expect(found.map((one) => one.code)).toContain("policy_unknown");
    expect(found.map((one) => one.about)).toContain("public.invoice.framework_all");
  });

  test("the same name, said whole, and reached by a role, is no finding", async () => {
    // The calibration of the three above. Without it, a check that called every policy of
    // those two names a stranger would pass each of them and refuse every database the
    // framework itself makes.
    expect(await throughARole("true", "true")).toEqual([]);
  });

  test("asked about users apart without the second user's reading, it says nothing of it", async () => {
    // What a caller gets when it reads as one user and asks about two: the questions
    // about the second user are not asked, so they are not answered either. Said as
    // nothing found and never as nothing wrong — the two read alike in a summary and are
    // not the same at all, which is why the start itself always asks both.
    const served = await servedDatabase(THE_INVOICE);
    dropped.push(served.drop);
    await ask(served.admin, `grant select on invoice to ${served.users.framework}`);

    const client = new pg.Client({ connectionString: served.app });
    await client.connect();
    try {
      const asks = async <Row>(sql: string): Promise<readonly Row[]> =>
        (await client.query(sql)).rows as readonly Row[];
      const read = await whatTheStartReads([asks], asks);
      expect(read.frameworkUser).toBeUndefined();
      expect(
        whatStopsTheStart(read, "users_apart", { withoutCustomer: [], definerFunctions: [] }),
      ).toEqual([]);
    } finally {
      await client.end();
    }
  });
});
