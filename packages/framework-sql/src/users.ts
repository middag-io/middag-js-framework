/**
 * What a user of the database may do, read from the catalogue when a store opens.
 *
 * Row-level security shows a user only the rows of the customer that was set, and every
 * attribute here is a way around that: a superuser ignores the policies, `BYPASSRLS` says
 * so in its name, `REPLICATION` reads the whole stream, and `pg_read_all_data` is a role
 * that reaches every table. One of them on the user of a service turns the second barrier
 * of middag-io/middag-js-framework#17 into a decoration that still reports green.
 *
 * Two rules hold the whole file.
 *
 * **It asks about `current_user`, and never about the name in the address.** Some providers
 * want a suffix there to find the database — `app.abc123` — and a check that compared names
 * would read a user that does not exist and find nothing wrong with it.
 *
 * **`rolname` is cast to `text`, and that cast is load-bearing.** `array_agg(rolname)`
 * gives `name[]`, which the driver has no reader for: it hands back the raw string
 * `"{pg_read_all_data}"`, a loop over it reads one character at a time, and every check
 * about belonging finds nothing while the whole file still reports green. It was written
 * without the cast first, and the tests, which read a real catalogue, said so. Measured:
 * taking the cast off again kills four of them, and the shape of the empty case —
 * `array[]::text[]` or `'{}'` — changes nothing either way.
 *
 * **"Belongs to" is `MEMBER` and never `SET`.** A user with only `ADMIN OPTION` in a role
 * answers false to `SET`, and can then grant `SET` to itself. Asking the lenient question
 * is how a check like this passes for a year and then does not.
 */
import { AppError } from "@middag-io/framework";

/** How the users of this database are arranged. */
export type Mode = "users_apart" | "same_user";

/** What one user is, as the catalogue has it. */
export interface Attributes {
  readonly user: string;
  readonly superuser: boolean;
  readonly bypassRls: boolean;
  readonly replication: boolean;
  /** The roles it belongs to, by `MEMBER`: inherited or not, the whole way up. */
  readonly inside: readonly string[];
  /** It owns the database the store is opening on. */
  readonly ownsTheDatabase: boolean;
}

/** The one statement this file sends, written here so that a test can send the same. */
export const ABOUT_THE_USER = `
  select
    current_user as user,
    r.rolsuper as superuser,
    r.rolbypassrls as "bypassRls",
    r.rolreplication as replication,
    coalesce((
      select array_agg(held.rolname::text order by held.rolname)
      from pg_roles held
      where held.rolname <> current_user and pg_has_role(current_user, held.oid, 'MEMBER')
    ), array[]::text[]) as inside,
    exists (
      select 1 from pg_database d
      where d.datname = current_database() and d.datdba = r.oid
    ) as "ownsTheDatabase"
  from pg_roles r
  where r.rolname = current_user
`;

/**
 * Roles that reach every table whatever the policies say. They are the ones a managed
 * database hands out without being asked, and each one of them is the whole barrier.
 */
const REACHES_EVERYTHING = [
  "pg_read_all_data",
  "pg_write_all_data",
  "pg_execute_server_program",
  "pg_read_server_files",
  "pg_write_server_files",
];

/** One thing that is wrong, said so that the message can name it without naming a password. */
export interface Finding {
  readonly user: string;
  readonly says: string;
}

/**
 * What is wrong with one user, in the order it is worth reading.
 *
 * It answers a list and not the first thing it finds: a deploy that has three of these
 * wants to see three, not to fix one and meet the next.
 */
export function whatIsWrongWith(
  who: Attributes,
  mode: Mode,
  others: { readonly superusers: readonly string[]; readonly loose: readonly string[] },
): readonly Finding[] {
  const found: Finding[] = [];
  const say = (says: string): number => found.push({ user: who.user, says });

  if (who.superuser) say("is a superuser, and a superuser ignores every policy");
  if (who.bypassRls) say("has BYPASSRLS, which is a way past row-level security by name");
  if (who.replication) say("has REPLICATION, which reads the whole stream without the policies");

  // The owner of a table is not held by its policies unless the table says `FORCE`, so the
  // owner of the database is never the user of a service. With one user for everything,
  // middag-io/middag-js-framework#17 makes every table `FORCE` and this is the shape asked
  // for, not a mistake.
  if (who.ownsTheDatabase && mode === "users_apart") {
    say("owns the database, and the owner of a table is not held by its own policies");
  }

  for (const role of who.inside) {
    if (REACHES_EVERYTHING.includes(role)) {
      say(`belongs to ${role}, which reaches every table whatever the policies say`);
    }
  }
  for (const role of who.inside) {
    if (others.superusers.includes(role)) say(`belongs to ${role}, which is a superuser`);
    else if (others.loose.includes(role)) {
      say(`belongs to ${role}, which has BYPASSRLS or REPLICATION`);
    }
  }
  return found;
}

/** The refusal, with every finding in it and nothing of the address. */
export function refuseTheUsers(found: readonly Finding[]): AppError {
  return new AppError({
    kind: "internal",
    code: "database_user_unsafe",
    message: `The users of the database may do more than they must: ${found
      .map((one) => `${one.user} ${one.says}`)
      .join("; ")}.`,
  });
}
