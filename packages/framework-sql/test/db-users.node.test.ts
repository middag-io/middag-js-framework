/**
 * What a user of the database may do, read from a real catalogue.
 *
 * Every case here is made with `create role` and read back with the one statement the
 * store sends. A double would answer whatever this file told it to, and what is being
 * proved is what Postgres says about a role — which is the whole point of the check.
 */
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

/**
 * Every file of this suite makes a database of its own, against one server, at the same
 * time. Making one is quick alone and is not under that load: the default of five seconds
 * is a limit on the machine and not on the code, and a hook that times out there reads
 * like a defect that is not one.
 */
const SLOW = 60_000;
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });
import { Pool } from "pg";
import { ABOUT_THE_USER, refuseTheUsers, whatIsWrongWith } from "../src/users.js";
import type { Attributes, Finding } from "../src/users.js";
import { verdictOn, whyItFailed } from "./support/needs.js";
import { DATABASE } from "./support/where.js";

const verdict = verdictOn(DATABASE !== undefined, process.env["CI"] === "true");

test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

const NAME = "fw_check";
const PASSWORD = "only-of-the-test";
const PLAIN = `${NAME}_plain`;
const EVERY = [PLAIN, `${NAME}_super`, `${NAME}_bypass`, `${NAME}_repl`, `${NAME}_admin_only`];
const NOTHING = { superusers: [] as string[], loose: [] as string[] };

function addressOf(user: string): string {
  const was = new URL(DATABASE ?? "postgres://nobody@127.0.0.1:1/none");
  was.username = user;
  was.password = PASSWORD;
  return was.toString();
}

describe.skipIf(verdict !== "run")("what a user of the database may do", () => {
  const server = new Pool({ connectionString: DATABASE });

  async function tidy(): Promise<void> {
    for (const one of EVERY) await server.query(`drop role if exists ${one}`);
    await server.query(`drop role if exists ${NAME}_loose_role`);
  }

  beforeAll(async () => {
    await tidy();
    for (const one of EVERY) {
      await server.query(`create role ${one} login password '${PASSWORD}'`);
    }
    await server.query(`alter role ${NAME}_super superuser`);
    await server.query(`alter role ${NAME}_bypass bypassrls`);
    await server.query(`alter role ${NAME}_repl replication`);
    await server.query(`create role ${NAME}_loose_role bypassrls`);
  });

  afterAll(async () => {
    await tidy();
    await server.end();
  });

  /** What the store reads, read as the store reads it: as that user, about itself. */
  async function attributesOf(user: string): Promise<Attributes> {
    const theirs = new Pool({ connectionString: addressOf(user) });
    try {
      const said = await theirs.query<Attributes>(ABOUT_THE_USER);
      return said.rows[0] as Attributes;
    } finally {
      await theirs.end();
    }
  }

  async function wrongWith(user: string, mode: "users_apart" | "same_user" = "users_apart") {
    return whatIsWrongWith(await attributesOf(user), mode, NOTHING);
  }

  test("it asks about current_user, and not about a name given to it", async () => {
    // Some providers want a suffix in the name of the address to find the database, such
    // as `app.abc123`. A check that compared the name it was handed would read a role that
    // does not exist and find nothing wrong with it.
    expect((await attributesOf(PLAIN)).user).toBe(PLAIN);
  });

  test("a plain user is nothing to complain about", async () => {
    expect(await wrongWith(PLAIN)).toEqual([]);
  });

  const BY_ATTRIBUTE = [
    { user: `${NAME}_super`, says: "superuser" },
    { user: `${NAME}_bypass`, says: "BYPASSRLS" },
    { user: `${NAME}_repl`, says: "REPLICATION" },
  ];

  test.each(BY_ATTRIBUTE)("$user is refused for $says", async ({ user, says }) => {
    const found = await wrongWith(user);
    expect(found.map((one) => one.says).join(" | ")).toContain(says);
  });

  test("a superuser belongs to every role, and that is said as well", async () => {
    // `pg_has_role` answers true for a superuser whatever the role, so the list is every
    // role on the server. It is not noise: each line is true, and a deploy that reads them
    // learns that this user is past every barrier there is and not only the first one.
    const found = await wrongWith(`${NAME}_super`);
    const said = found.map((one) => one.says).join(" | ");
    expect(said).toContain("is a superuser");
    expect(said).toContain("pg_read_all_data");
    expect(found.length).toBeGreaterThan(1);
  });

  test("belonging to a role that reaches every table is refused", async () => {
    await server.query(`grant pg_read_all_data to ${PLAIN}`);
    try {
      const found = await wrongWith(PLAIN);
      expect(found.map((one) => one.says).join(" ")).toContain("pg_read_all_data");
    } finally {
      await server.query(`revoke pg_read_all_data from ${PLAIN}`);
    }
  });

  test("a user with only ADMIN OPTION in such a role is refused too", async () => {
    // The case the issue names, and the one a lenient question misses. Measured here:
    // `MEMBER` is true and `SET` is false, so a check written with `SET` reads this user
    // as clean — and this user can then grant `SET` to itself, because it is the admin.
    await server.query(
      `grant pg_read_all_data to ${NAME}_admin_only with admin option, inherit false, set false`,
    );
    try {
      const asked = await server.query<{ member: boolean; can_set: boolean }>(
        "select pg_has_role($1, 'pg_read_all_data', 'MEMBER') as member, " +
          "pg_has_role($1, 'pg_read_all_data', 'SET') as can_set",
        [`${NAME}_admin_only`],
      );
      expect(asked.rows[0]).toEqual({ member: true, can_set: false });

      const found = await wrongWith(`${NAME}_admin_only`);
      expect(found.map((one) => one.says).join(" ")).toContain("pg_read_all_data");
    } finally {
      await server.query(`revoke pg_read_all_data from ${NAME}_admin_only`);
    }
  });

  test("belonging to a role that is loose is refused, and said by its name", async () => {
    await server.query(`grant ${NAME}_loose_role to ${PLAIN}`);
    try {
      const who = await attributesOf(PLAIN);
      const found = whatIsWrongWith(who, "users_apart", {
        superusers: [],
        loose: [`${NAME}_loose_role`],
      });
      expect(found).toHaveLength(1);
      expect(found[0]?.says).toContain(`${NAME}_loose_role`);
    } finally {
      await server.query(`revoke ${NAME}_loose_role from ${PLAIN}`);
    }
  });

  test("belonging to a role that is itself a superuser is refused", async () => {
    // Not the same as being one: the user has nothing on it, and reaches everything
    // through a role somebody granted it. `rolsuper` of the user is false, so only the
    // list of what it belongs to finds this.
    const who: Attributes = {
      user: "app",
      superuser: false,
      bypassRls: false,
      replication: false,
      inside: ["the_admin_role"],
      ownsTheDatabase: false,
    };
    const found = whatIsWrongWith(who, "users_apart", {
      superusers: ["the_admin_role"],
      loose: [],
    });
    expect(found).toHaveLength(1);
    expect(found[0]?.says).toContain("is a superuser");
    expect(found[0]?.says).toContain("the_admin_role");
  });

  test("a role that is both a superuser and loose is said once, as the worse of the two", () => {
    const who: Attributes = {
      user: "app",
      superuser: false,
      bypassRls: false,
      replication: false,
      inside: ["both"],
      ownsTheDatabase: false,
    };
    const found = whatIsWrongWith(who, "users_apart", {
      superusers: ["both"],
      loose: ["both"],
    });
    expect(found).toHaveLength(1);
    expect(found[0]?.says).toContain("is a superuser");
  });

  test("more than one thing wrong is said all at once", async () => {
    // A deploy with three of these wants to see three, and not to fix one and meet the
    // next one on the way back.
    const who: Attributes = {
      user: "app",
      superuser: false,
      bypassRls: true,
      replication: true,
      inside: ["pg_write_all_data"],
      ownsTheDatabase: true,
    };
    const found = whatIsWrongWith(who, "users_apart", NOTHING);
    expect(found).toHaveLength(4);
  });

  test("owning the database is wrong apart, and is the shape asked for with one user", () => {
    const owner: Attributes = {
      user: "app",
      superuser: false,
      bypassRls: false,
      replication: false,
      inside: [],
      ownsTheDatabase: true,
    };
    expect(whatIsWrongWith(owner, "users_apart", NOTHING)).toHaveLength(1);
    // With one user for everything, every table is `FORCE` and the owner is held by the
    // policies like anybody else. Refusing here would refuse the mode itself.
    expect(whatIsWrongWith(owner, "same_user", NOTHING)).toEqual([]);
  });

  test("the refusal names every finding, and nothing of the address", () => {
    const found: Finding[] = [
      { user: "app", says: "has BYPASSRLS, which is a way past row-level security by name" },
      { user: "framework", says: "is a superuser, and a superuser ignores every policy" },
    ];
    const refused = refuseTheUsers(found);
    expect(refused.code).toBe("database_user_unsafe");
    expect(refused.kind).toBe("internal");
    expect(refused.message).toContain("app has BYPASSRLS");
    expect(refused.message).toContain("framework is a superuser");
    expect(refused.message).not.toContain(PASSWORD);
    expect(refused.message).not.toContain("postgres://");
  });
});
