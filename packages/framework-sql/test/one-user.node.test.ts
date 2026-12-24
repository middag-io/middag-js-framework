/**
 * One user for the service, the migrations and the tables of the framework.
 *
 * The mode exists for a provider that will not let a project make users, and
 * middag-io/middag-js-framework#18 is plain about what it costs. The test that matters is
 * the first: **without the mark a migration changes nothing and says nothing**, because
 * `force row level security` holds for the owner too and the policy compares a customer
 * the migration never set. A silent no-op in a migration is the worst shape a defect can
 * take — the deploy is green, the data is not there, and nothing points at either.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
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

const dropped: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(dropped.splice(0).map((drop) => drop()));
});

/** The project of these tests: a table with a customer, and rows in it. */
const MAKES = {
  "0001_invoice.sql":
    "create table invoice (customer_ref text not null, id text not null, total int not null," +
    " primary key (customer_ref, id));\n" +
    "select framework_protect('invoice');\n" +
    "insert into invoice (customer_ref, id, total) values ('a','i1',10),('b','i2',20);\n",
};

/**
 * A database whose owner is **not** a superuser, and the address of that owner.
 *
 * This is the whole test, and the first version of this file did not have it: a superuser
 * ignores every policy, so a migration run as one changes every row whatever `force row
 * level security` says. Both mutations of the mark survived, and the method is what said
 * so — the tests passed and were testing nothing.
 */
async function ownedByAnOrdinaryUser(): Promise<{ url: string; owner: string }> {
  const made = await freshDatabase();
  dropped.push(made.drop);
  const owner = `ou_owner_${process.pid}`;
  await ask(made.url, `drop role if exists ${owner}`).catch(() => undefined);
  await ask(made.url, `create role ${owner} login password 'x' nobypassrls`);
  await ask(made.url, `alter database ${new URL(made.url).pathname.slice(1)} owner to ${owner}`);
  await ask(made.url, `grant all on schema public to ${owner}`);
  const where = new URL(made.url);
  where.username = owner;
  where.password = "x";
  dropped.push(async () => {
    await ask(address as string, `drop role if exists ${owner}`).catch(() => undefined);
  });
  return { url: where.toString(), owner };
}

async function migrated(
  mode: "apart" | "same_user",
  project: Record<string, string>,
): Promise<string> {
  const made = await ownedByAnOrdinaryUser();
  const users =
    mode === "apart"
      ? { mode, app: "ou_app", framework: "ou_fw", across: "ou_across" }
      : { mode, app: made.owner, framework: made.owner, across: made.owner };
  for (const role of new Set(Object.values(users).filter((one) => one !== mode))) {
    await ask(address as string, `create role ${role} login password 'x' nobypassrls`).catch(
      () => undefined,
    );
  }
  const options: RunnerOptions = {
    url: made.url,
    environment: "test",
    framework: readMigrations(FRAMEWORK, "framework"),
    project: readMigrations(folderOf(project), "project"),
    waitSeconds: 10,
    plan: false,
    users,
  };
  await migrate(options);
  // The address of the administrator, which is what reads the table afterwards. The owner
  // under `force` and with no customer set reads nothing at all — correctly, and uselessly
  // for a test that is asking what is in there.
  const asAdmin = new URL(address as string);
  asAdmin.pathname = new URL(made.url).pathname;
  return asAdmin.toString();
}

describe.skipIf(verdict !== "run")("one user for everything", () => {
  test("a migration with an update changes every row", async () => {
    // Without the mark this passes with the deploy green and the rows untouched: `update`
    // under a policy that matches nothing changes nothing and raises nothing.
    const url = await migrated("same_user", {
      ...MAKES,
      "0002_raise.sql": "update invoice set total = total + 1;\n",
    });
    const rows = await ask<{ total: number }>(url, "select total from invoice order by id");
    expect(rows.map((one) => one.total)).toEqual([11, 21]);
  });

  test("and so does one in a file that runs outside a transaction", async () => {
    // `-- no-transaction` is for `create index concurrently`, and a `set local` there is
    // gone before the first statement. The mark is set in the connection for this reason.
    const url = await migrated("same_user", {
      ...MAKES,
      "0002_raise.sql": "-- no-transaction\nupdate invoice set total = total + 5;\n",
    });
    const rows = await ask<{ total: number }>(url, "select total from invoice order by id");
    expect(rows.map((one) => one.total)).toEqual([15, 25]);
  });

  test("with the users apart, a migration changes every row without any mark", async () => {
    // The owner there is not the service, and nothing forces a policy on it for this. The
    // mark is the price of the other mode and not a thing both pay.
    const url = await migrated("apart", {
      ...MAKES,
      "0002_raise.sql": "update invoice set total = total + 1;\n",
    });
    const rows = await ask<{ total: number }>(url, "select total from invoice order by id");
    expect(rows.map((one) => one.total)).toEqual([11, 21]);
  });

  test("app setting the mark by hand, with the users apart, reads nothing more", async () => {
    // What keeps the mark honest is **who** the policy is for and not which mode it is:
    // it is made for the role that ran `framework_protect`, which is the owner. With the
    // users apart, `app` is another role, so setting the mark buys it exactly nothing.
    // With one user for everything they are the same role, and the `README.md` says that
    // is what the mode costs.
    const url = await migrated("apart", MAKES);
    const where = new URL(url);
    where.username = "ou_app";
    where.password = "x";
    const seen = await ask<{ id: string }>(
      where.toString(),
      "select set_config('framework.migration','yes',true) as _, id from invoice",
    );
    expect(seen).toEqual([]);
  });

  test("a table protected in this mode still hides the rows of another customer", async () => {
    // The mode is weaker, and this is the line where it is not: the customer still holds.
    const url = await migrated("same_user", MAKES);
    const seen = await ask<{ id: string }>(url, "select id from invoice where customer_ref = 'a'");
    expect(seen.map((one) => one.id)).toEqual(["i1"]);
  });
});
