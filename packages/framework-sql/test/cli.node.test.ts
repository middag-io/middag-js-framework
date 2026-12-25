/**
 * The program. `bin.ts` is three lines around `main`, and this is where `main` is called,
 * with its own place to write, so that what came out can be read.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { addToD1, environmentSql, main } from "../src/program/cli.js";
import type { Console } from "../src/program/cli.js";
import { ask, folderOf, freshDatabase } from "./support/postgres.js";
import { addressOf, verdictOn, whyItFailed } from "./support/needs.js";

const SLOW = 60_000;

// Every test here opens a database of its own and talks to a real Postgres, and the suite
// runs many files at once. The limit is of the file, named once, so that a slow machine
// does not turn into a test that seems to have found something.
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });

const address = addressOf("TEST_POSTGRES_URL");
const verdict = verdictOn(address !== undefined, process.env["CI"] === "true");

// Asked by the file, because only the file knows it was collected: a job that runs
// another package alone has no database and is not a job that is wrong.
test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

function said(): Console & { out: (line: string) => void; lines: string[]; errors: string[] } {
  const lines: string[] = [];
  const errors: string[] = [];
  return {
    lines,
    errors,
    out: (line: string) => void lines.push(line),
    err: (line: string) => void errors.push(line),
  };
}

const dropped: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(dropped.splice(0).map((drop) => drop()));
});

async function database(): Promise<string> {
  const made = await freshDatabase();
  dropped.push(made.drop);
  return made.url;
}

describe("the program, before it opens anything", () => {
  test("with no command it says what it does, and leaves with 2", async () => {
    const heard = said();
    expect(await main([], heard, {})).toBe(2);
    expect(heard.lines.join("\n")).toContain("framework-sql <command>");
  });

  test("--help is asked for, and leaves with 0", async () => {
    const heard = said();
    expect(await main(["--help"], heard, {})).toBe(0);
  });

  test("a command it does not have is refused by name", async () => {
    const heard = said();
    expect(await main(["migrat"], heard, {})).toBe(2);
    expect(heard.errors.join("\n")).toContain("migrat");
  });

  test("an argument it does not have is refused, and nothing runs", async () => {
    const heard = said();
    expect(await main(["migrate", "--database", "x"], heard, {})).toBe(2);
    expect(heard.errors.join("\n")).toContain("invalid_argument");
  });

  test("the address comes from the environment, and its absence is said by its name", async () => {
    const heard = said();
    expect(await main(["migrate", "--environment", "test"], heard, {})).toBe(1);
    expect(heard.errors.join("\n")).toContain("database_owner_url_missing");
  });

  test("a name of an environment is a word, and anything else is refused", async () => {
    for (const name of ["Production", "pro duction", "'; drop table framework_environment; --"]) {
      const heard = said();
      expect(await main(["environment-d1", "--environment", name], heard, {})).toBe(1);
      expect(heard.errors.join("\n")).toContain("environment_name_invalid");
    }
    const missing = said();
    expect(await main(["environment-d1"], missing, {})).toBe(1);
    expect(missing.errors.join("\n")).toContain("environment_missing");
  });

  test("the SQL of the environment writes only when the table is empty", () => {
    const sql = environmentSql("staging");
    expect(sql).toContain("insert into framework_environment");
    expect(sql).toContain("'staging'");
    expect(sql).toContain("where not exists (select 1 from framework_environment)");
  });

  test("a folder of migrations that is a file is said by its code, not read as empty", async () => {
    // An empty folder and a folder that cannot be read answer the same to a reader that
    // only catches "it is not there", and they are not the same thing at all.
    const folder = folderOf({ "0001_one.sql": "select 1" });
    const heard = said();
    expect(
      await main(
        ["migrate", "--environment", "test", "--dir", join(folder, "0001_one.sql")],
        heard,
        {
          DATABASE_OWNER_URL: "postgres://nobody@127.0.0.1:1/none",
        },
      ),
    ).toBe(1);
    expect(heard.errors.join("\n")).toContain("migration_folder_unreadable");
  });

  test("an error this program did not name is not turned into a code of its own", async () => {
    // Exit 1 with a code means "refused, and here is why". Anything else is a fault, and
    // a fault that leaves by the same door as a refusal is a fault nobody will look for.
    const breaks = {
      out: () => {
        throw new TypeError("the place this writes to is gone");
      },
      err: () => undefined,
    };
    // A command whose work is inside the part that catches, so that what is under test
    // is the catching and not the order of the lines.
    await expect(main(["environment-d1", "--environment", "staging"], breaks, {})).rejects.toThrow(
      "the place this writes to is gone",
    );
  });

  test("environment-d1 writes its SQL and leaves with 0", async () => {
    const heard = said();
    expect(await main(["environment-d1", "--environment", "staging"], heard, {})).toBe(0);
    expect(heard.lines.join("\n")).toContain("'staging'");
  });

  test("add-d1 through the program copies into the folder it was given", async () => {
    const folder = folderOf({});
    const heard = said();
    expect(await main(["add-d1", "--dir", folder], heard, {})).toBe(0);
    expect(readdirSync(folder).sort()).toEqual([
      "0001_framework_environment.sql",
      "0002_framework_customer_access.sql",
    ]);
  });

  test("--users is read whole, or refused by name", async () => {
    const nowhere = { DATABASE_OWNER_URL: "postgres://nobody@127.0.0.1:1/none" };
    const cases: readonly (readonly [readonly string[], string])[] = [
      [["--app", "svc"], "users_missing"],
      [["--users", "neither"], "users_invalid"],
      [["--users", "apart"], "users_missing"],
      [["--users", "apart", "--app", "Not A Role"], "users_invalid"],
      [["--users", "apart", "--app", "svc"], "users_missing"],
      [["--users", "apart", "--app", "svc", "--framework", "fw"], "users_missing"],
      // One role for the three, and a second name is a contradiction, not a choice.
      [["--users", "same_user", "--app", "svc", "--framework", "other"], "users_invalid"],
      [["--users", "same_user", "--app", "svc", "--across", "other"], "users_invalid"],
    ];
    for (const [args, code] of cases) {
      const heard = said();
      expect(
        await main(["migrate", "--environment", "test", ...args], heard, nowhere),
        args.join(" "),
      ).toBe(1);
      expect(heard.errors.join("\n"), args.join(" ")).toContain(code);
    }
  });

  test("add-d1 without a folder is refused", async () => {
    const heard = said();
    expect(await main(["add-d1"], heard, {})).toBe(1);
    expect(heard.errors.join("\n")).toContain("dir_missing");
  });
});

describe("add-d1", () => {
  test("copies what is not there, with the next free number, and then copies nothing", () => {
    const folder = folderOf({ "0001_theirs.sql": "create table theirs (id integer);" });

    const first = said();
    expect(addToD1(folder, first)).toBe(2);
    expect(readdirSync(folder).sort()).toEqual([
      "0001_theirs.sql",
      "0002_framework_environment.sql",
      "0003_framework_customer_access.sql",
    ]);
    expect(first.lines.join("\n")).toContain("0002_framework_environment.sql");
    expect(first.lines.join("\n")).toContain("0003_framework_customer_access.sql");

    const again = said();
    expect(addToD1(folder, again)).toBe(0);
    expect(readdirSync(folder).sort()).toEqual([
      "0001_theirs.sql",
      "0002_framework_environment.sql",
      "0003_framework_customer_access.sql",
    ]);
    expect(again.lines.join("\n")).toContain("already there");
  });

  test("an empty folder of a project takes the framework from the first number", () => {
    const folder = folderOf({});
    expect(addToD1(folder, said())).toBe(2);
    expect(readdirSync(folder).sort()).toEqual([
      "0001_framework_environment.sql",
      "0002_framework_customer_access.sql",
    ]);
  });

  test("what it copied is the file of the framework, byte for byte", () => {
    const folder = folderOf({});
    addToD1(folder, said());
    const mine = fileURLToPath(
      new URL("../migrations/d1/0001_framework_environment.sql", import.meta.url),
    );
    expect(
      execFileSync("shasum", ["-a", "256", join(folder, "0001_framework_environment.sql")])
        .toString()
        .split(" ")[0],
    ).toBe(execFileSync("shasum", ["-a", "256", mine]).toString().split(" ")[0]);
  });
});

describe.skipIf(verdict !== "run")("the program, against a database", () => {
  test(
    "migrate says what it applied, and --plan says what it would",
    async () => {
      const url = await database();
      const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint);" });
      const environment = { DATABASE_OWNER_URL: url };

      const plan = said();
      expect(
        await main(["migrate", "--environment", "test", "--dir", dir, "--plan"], plan, environment),
      ).toBe(0);
      expect(plan.lines.join("\n")).toContain("would apply    project 0001_customer.sql");

      const run = said();
      expect(await main(["migrate", "--environment", "test", "--dir", dir], run, environment)).toBe(
        0,
      );
      expect(run.lines.join("\n")).toContain("applied        project 0001_customer.sql");

      const status = said();
      expect(await main(["status", "--dir", dir], status, environment)).toBe(0);
      expect(status.lines.join("\n")).toContain("environment    test");
      expect(status.lines.join("\n")).toContain("nothing is missing");
    },
    SLOW,
  );

  test(
    "a run that is refused leaves with 1 and says the code",
    async () => {
      const url = await database();
      const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint);" });
      const environment = { DATABASE_OWNER_URL: url };

      await main(["migrate", "--environment", "test", "--dir", dir], said(), environment);
      writeFileSync(join(dir, "0001_customer.sql"), "create table customer (id bigint);\n");

      const heard = said();
      expect(
        await main(["migrate", "--environment", "test", "--dir", dir], heard, environment),
      ).toBe(1);
      expect(heard.errors.join("\n")).toContain("migration_changed");
    },
    SLOW,
  );

  test(
    "--wait is a count of seconds, and a word is refused before anything opens",
    async () => {
      const heard = said();
      expect(
        await main(["migrate", "--environment", "test", "--wait", "soon"], heard, {
          DATABASE_OWNER_URL: "postgres://nobody@127.0.0.1:1/none",
        }),
      ).toBe(1);
      expect(heard.errors.join("\n")).toContain("wait_invalid");
    },
    SLOW,
  );

  test(
    "status says what is missing, what began and did not end, and when there is no name yet",
    async () => {
      const url = await database();
      const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint);" });
      const environment = { DATABASE_OWNER_URL: url };

      // Before anything: no name, and three files missing.
      const empty = said();
      expect(await main(["status", "--dir", dir], empty, environment)).toBe(0);
      expect(empty.lines.join("\n")).toContain("environment    (none written yet)");
      expect(empty.lines.join("\n")).toContain("missing        project 0001_customer.sql");

      // A file that runs alone and fails leaves a row that says it began, and `status` is
      // where somebody finds out, so it has to say that and not list it as applied.
      const alone = folderOf({ "0001_alone.sql": "-- no-transaction\nselect 1 / 0;" });
      await main(["migrate", "--environment", "test", "--dir", alone], said(), environment);
      const begun = said();
      expect(await main(["status", "--dir", alone], begun, environment)).toBe(0);
      expect(begun.lines.join("\n")).toContain("(started, and did not end)");
    },
    SLOW,
  );

  test(
    "a second run says there is nothing to apply, and --plan says so too",
    async () => {
      const url = await database();
      const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint);" });
      const environment = { DATABASE_OWNER_URL: url };

      // `--wait` is read here, with a number it accepts.
      await main(
        ["migrate", "--environment", "test", "--dir", dir, "--wait", "5"],
        said(),
        environment,
      );

      const again = said();
      expect(
        await main(["migrate", "--environment", "test", "--dir", dir], again, environment),
      ).toBe(0);
      expect(again.lines.join("\n")).toContain("nothing to apply");

      const plan = said();
      expect(
        await main(["migrate", "--environment", "test", "--dir", dir, "--plan"], plan, environment),
      ).toBe(0);
      expect(plan.lines.join("\n")).toContain("nothing to apply");
    },
    SLOW,
  );

  test(
    "--users writes the roles once, and one role serves for the three with same_user",
    async () => {
      const url = await database();
      const environment = { DATABASE_OWNER_URL: url };
      const dir = folderOf({});

      // The role itself, which `users.sql` makes before the first migration. Named here
      // because the runner now settles the permissions of the framework's own tables as
      // soon as it knows the users, and a name with no role behind it is refused by name.
      await ask(url, "create role one_of_them login password 'x' nobypassrls").catch(
        () => undefined,
      );

      const heard = said();
      expect(
        await main(
          [
            "migrate",
            "--environment",
            "test",
            "--dir",
            dir,
            "--users",
            "same_user",
            "--app",
            "one_of_them",
          ],
          heard,
          environment,
        ),
      ).toBe(0);

      expect(
        (
          await ask<{ said: string }>(
            url,
            "select key || '=' || value as said from framework_setting order by key",
          )
        ).map((row) => row.said),
      ).toEqual([
        "user_across=one_of_them",
        "user_app=one_of_them",
        "user_framework=one_of_them",
        "users=same_user",
      ]);

      // And the same run again, with the same names, is not a change.
      const again = said();
      expect(
        await main(
          [
            "migrate",
            "--environment",
            "test",
            "--dir",
            dir,
            "--users",
            "same_user",
            "--app",
            "one_of_them",
          ],
          again,
          environment,
        ),
      ).toBe(0);
    },
    SLOW,
  );

  test(
    "the program on disk runs, shebang and all",
    async () => {
      const url = await database();
      const dir = folderOf({ "0001_customer.sql": "create table customer (id bigint);" });
      const bin = fileURLToPath(new URL("../dist/program/bin.js", import.meta.url));

      const out = execFileSync(
        process.execPath,
        [bin, "migrate", "--environment", "test", "--dir", dir],
        {
          env: { ...process.env, DATABASE_OWNER_URL: url },
        },
      ).toString();

      expect(out).toContain("applied        project 0001_customer.sql");
      expect(await ask(url, "select 1 from customer")).toEqual([]);
    },
    SLOW,
  );
});
