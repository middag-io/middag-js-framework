/**
 * A database a store may actually be opened over, which is not the one the tests had.
 *
 * Until the start read the database, every test here opened its store as the administrator
 * of the server: a superuser, which ignores every policy, over tables with no policy at
 * all. Each of those tests passed, and together they said nothing about the second
 * barrier — the one `middag-io/middag-js-framework#17` is about. The moment the start was
 * wired to `openPostgres`, thirty-nine of them went red at once, and every one of the
 * findings was true.
 *
 * So this is what a served database looks like, in the shape a project is told to build
 * one: an owner that runs the migrations, three ordinary users that do not, the framework
 * applied, and the tables of the project protected by `framework_protect` — the function
 * of the framework and not a policy written by hand, because what has to hold is that the
 * framework approves its own output.
 *
 * It is here and not in `postgres.ts` beside the other helpers for a smaller reason: that
 * file is already long, and this is the one piece every file of the suite now opens with.
 */
import { fileURLToPath } from "node:url";
import { secret } from "@middag-io/framework";
import type { Secret } from "@middag-io/framework";
import { readMigrations } from "../../src/program/migrations.js";
import { migrate } from "../../src/program/runner.js";
import { addressOf } from "./needs.js";
import { ask, folderOf, freshDatabase } from "./postgres.js";

const FRAMEWORK = fileURLToPath(new URL("../../migrations/postgres", import.meta.url));

/**
 * A role of the database belongs to the whole server, and the files of this suite run
 * against one server at the same time. Two files that made `svc_app` would be the same
 * user, and the first to drop it would take it from under the other.
 */
let made = 0;
function named(what: string): string {
  return `svc_${what}_${process.pid}_${made}`;
}

/** The three users a store is opened with, and the one that made the tables. */
export interface ServedUsers {
  readonly app: string;
  readonly framework: string;
  readonly across: string;
}

/** A database with the framework in it, and the addresses to reach it by. */
export interface Served {
  /** The user of the service: held by the policies, and the one a store opens with. */
  readonly app: string;
  readonly framework: string;
  readonly across: string;
  /**
   * The administrator. For a test that has to see what is really in a table, past every
   * policy — which is what makes it the wrong address to open a store with.
   */
  readonly admin: string;
  readonly users: ServedUsers;
  readonly drop: () => Promise<void>;
}

/** The three credentials, as `openPostgres` is given them. */
export function credentials(served: Served): {
  app: Secret;
  framework: Secret;
  across: Secret;
} {
  return {
    app: secret(served.app),
    framework: secret(served.framework),
    across: secret(served.across),
  };
}

function addressOfRole(admin: string, role: string): string {
  const where = new URL(admin);
  where.username = role;
  where.password = "x";
  return where.toString();
}

/**
 * A fresh database, the framework applied, and the migrations of the project run.
 *
 * The project is given as files and not as statements for the same reason the runner
 * exists: a table protected outside a migration is a table that the next environment does
 * not have, and a test that took that shortcut would be proving a path no project uses.
 *
 * In `same_user` the three names are one role, and that role **owns the database** and
 * runs the migrations, because that is what the mode is: a provider that will not let a
 * project make users. It is still an ordinary role and not the administrator — a superuser
 * ignores every policy, so a test that opened its store as one would be measuring nothing,
 * which is how thirty-nine of them came to pass while the barrier was not there.
 */
export async function servedDatabase(
  project: Readonly<Record<string, string>> = {},
  mode: "apart" | "same_user" = "apart",
): Promise<Served> {
  made += 1;
  const own = await freshDatabase();
  const one = named("one");
  const users: ServedUsers =
    mode === "same_user"
      ? { app: one, framework: one, across: one }
      : { app: named("app"), framework: named("fw"), across: named("across") };

  for (const role of new Set(Object.values(users))) {
    // `nobypassrls` is the writing, and the check of `users.sql` is what holds the line.
    // Here it is said anyway, so that a role of these tests is the role a project makes.
    await ask(own.url, `create role ${role} login password 'x' nobypassrls`).catch(() => undefined);
  }

  const name = new URL(own.url).pathname.slice(1);
  const runAs =
    mode === "same_user"
      ? await (async () => {
          await ask(own.url, `alter database ${name} owner to ${users.app}`);
          await ask(own.url, `grant all on schema public to ${users.app}`);
          return addressOfRole(own.url, users.app);
        })()
      : own.url;

  await migrate({
    url: runAs,
    environment: "test",
    framework: readMigrations(FRAMEWORK, "framework"),
    project: readMigrations(folderOf({ ...project }), "project"),
    waitSeconds: 30,
    plan: false,
    users: { mode, ...users },
  });

  return {
    app: addressOfRole(own.url, users.app),
    framework: addressOfRole(own.url, users.framework),
    across: addressOfRole(own.url, users.across),
    admin: own.url,
    users,
    drop: async () => {
      // The database first: a role cannot be dropped while it still has a grant inside
      // one, and dropping the database takes the grants with it.
      await own.drop();
      const admin = addressOf("TEST_POSTGRES_URL") as string;
      for (const role of new Set(Object.values(users))) {
        await ask(admin, `drop role if exists ${role}`).catch(() => undefined);
      }
    },
  };
}
