/**
 * The program `framework-sql`. It reads `node:util`'s `parseArgs` and nothing else: a
 * runner that a pipeline calls with the credential of the owner is not the place for a
 * dependency that nobody looked at.
 */
import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { AppError, isAppError } from "@middag-io/framework";
import { readMigrations } from "./migrations.js";
import type { MigrationFile } from "./migrations.js";
import { migrate, readState } from "./runner.js";
import type { Users } from "./runner.js";

/** Where the program writes. A test gives its own and reads what came out. */
export interface Console {
  out(line: string): void;
  err(line: string): void;
}

/** What the program was given, beyond its arguments. */
export interface Environment {
  readonly DATABASE_OWNER_URL?: string | undefined;
}

/** The folder of this package, from which the migrations of the framework are read. */
function packageFolder(): string {
  return fileURLToPath(new URL("../..", import.meta.url));
}

/** A name of an environment is a word: it goes into SQL that a person runs by hand. */
const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const USAGE = `framework-sql <command>

  migrate --environment <name> [--dir migrations] [--wait 60] [--plan]
          [--users apart|same_user --app <role> [--framework <role>] [--across <role>]]
      Applies, on Postgres, what is missing. --plan says what would run and
      changes nothing. --users says, once, which roles users.sql made; a name
      that changes afterwards is refused, never written over.
  status [--environment <name>] [--dir migrations]
      The files applied, the missing ones and the environment.
  add-d1 --dir <folder>
      Copies the migrations of the framework that the folder of Wrangler does
      not have yet, each with the next free number.
  environment-d1 --environment <name>
      Prints the SQL that writes the name of the environment, for
      \`wrangler d1 execute\`, once in each database.

The address of the database is the environment variable DATABASE_OWNER_URL, and
never an argument.`;

function invalid(code: string, message: string): never {
  throw new AppError({ kind: "invalid", code, message });
}

function nameOf(given: string | undefined): string {
  if (given === undefined) {
    invalid("environment_missing", "--environment says which environment this database is.");
  }
  if (!NAME.test(given)) {
    invalid(
      "environment_name_invalid",
      "A name of an environment is lower case letters, digits, `_` and `-`, up to 64.",
    );
  }
  return given;
}

/** A role of the database, which goes into SQL that a migration runs. */
const ROLE = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * The users, when the run was told them. With `same_user` there is one role for the three,
 * and naming a second one is a contradiction rather than something to pick a winner from.
 */
function usersOf(values: {
  users?: string | undefined;
  app?: string | undefined;
  framework?: string | undefined;
  across?: string | undefined;
}): Users | undefined {
  if (values.users === undefined) {
    if (values.app !== undefined || values.framework !== undefined || values.across !== undefined) {
      invalid("users_missing", "--app, --framework and --across are read with --users.");
    }
    return undefined;
  }
  if (values.users !== "apart" && values.users !== "same_user") {
    invalid("users_invalid", "--users is apart or same_user.");
  }
  const app = values.app;
  if (app === undefined) invalid("users_missing", "--users needs --app, the role of the service.");
  // The three that name a role, and not every option the program was given: `--dir` is a
  // folder and reading it as a role is how this refused every run that had one.
  for (const [what, name] of [
    ["app", values.app],
    ["framework", values.framework],
    ["across", values.across],
  ] as const) {
    if (name === undefined) continue;
    if (!ROLE.test(name)) {
      invalid("users_invalid", `--${what} is a role of the database, and this one is not.`);
    }
  }
  if (values.users === "same_user") {
    for (const [what, name] of [
      ["framework", values.framework],
      ["across", values.across],
    ] as const) {
      if (name !== undefined && name !== app) {
        invalid("users_invalid", `--users same_user has one role, and --${what} names another.`);
      }
    }
    return { mode: "same_user", app, framework: app, across: app };
  }
  return {
    mode: "apart",
    app,
    framework: values.framework ?? invalid("users_missing", "--users apart needs --framework."),
    across: values.across ?? invalid("users_missing", "--users apart needs --across."),
  };
}

function urlOf(environment: Environment): string {
  const url = environment.DATABASE_OWNER_URL;
  if (url === undefined || url === "") {
    throw new AppError({
      kind: "not_configured",
      code: "database_owner_url_missing",
      message: "DATABASE_OWNER_URL is where the address of the database comes from.",
    });
  }
  return url;
}

function waitOf(given: string | undefined): number {
  if (given === undefined) return 60;
  const seconds = Number(given);
  if (!Number.isFinite(seconds) || seconds < 0) {
    invalid("wait_invalid", "--wait is a count of seconds, 0 or more.");
  }
  return seconds;
}

function shown(file: MigrationFile): string {
  return `${file.source} ${file.file}`;
}

function frameworkMigrations(dialect: "postgres" | "d1"): readonly MigrationFile[] {
  return readMigrations(join(packageFolder(), "migrations", dialect), "framework");
}

/**
 * The SQL that writes the name of the environment on D1. It writes only when the table is
 * empty, because Wrangler applies the same folder to the test database and to production,
 * and a second run must not give one of them the name of the other.
 */
export function environmentSql(name: string): string {
  return (
    `insert into framework_environment (one_row, name)\n` +
    `select 1, '${nameOf(name)}'\n` +
    `where not exists (select 1 from framework_environment);\n`
  );
}

/**
 * Copies the migrations of the framework that the folder of Wrangler does not hold yet,
 * each with the next free number. A file already there is known by the name after its
 * digits, so running this again copies nothing.
 */
export function addToD1(folder: string, console: Console): number {
  const theirs = readMigrations(folder, "project");
  const names = new Set(theirs.map((file) => file.name));
  let next = theirs.reduce((most, file) => Math.max(most, file.number), 0) + 1;

  let copied = 0;
  for (const file of frameworkMigrations("d1")) {
    if (names.has(file.name)) {
      console.out(`already there  ${file.name}`);
      continue;
    }
    const to = `${String(next).padStart(4, "0")}_${file.name}.sql`;
    copyFileSync(join(packageFolder(), "migrations", "d1", file.file), join(folder, to));
    console.out(`copied         ${to}`);
    next += 1;
    copied += 1;
  }
  if (copied === 0) console.out("nothing to copy");
  return copied;
}

/** What `migrate` and `status` both need to read. */
function foldersOf(values: { dir?: string | undefined }) {
  return {
    framework: frameworkMigrations("postgres"),
    project: readMigrations(values.dir ?? "migrations", "project"),
  };
}

async function runMigrate(
  values: {
    environment?: string | undefined;
    dir?: string | undefined;
    wait?: string | undefined;
    plan?: boolean | undefined;
    users?: string | undefined;
    app?: string | undefined;
    framework?: string | undefined;
    across?: string | undefined;
  },
  environment: Environment,
  console: Console,
): Promise<void> {
  const report = await migrate({
    url: urlOf(environment),
    environment: nameOf(values.environment),
    ...foldersOf(values),
    waitSeconds: waitOf(values.wait),
    plan: values.plan === true,
    users: usersOf(values),
  });

  if (values.plan === true) {
    console.out(`environment    ${report.environment ?? "(none written yet)"}`);
    if (report.pending.length === 0) console.out("nothing to apply");
    for (const file of report.pending) console.out(`would apply    ${shown(file)}`);
    return;
  }
  // Not `?? "(none)"`: a run that applied its files wrote the name and read it back, so
  // there is no run that reaches this line without one.
  console.out(`environment    ${report.environment as string}`);
  if (report.applied.length === 0) console.out("nothing to apply");
  for (const file of report.applied) console.out(`applied        ${shown(file)}`);
}

async function runStatus(
  values: { environment?: string | undefined; dir?: string | undefined },
  environment: Environment,
  console: Console,
): Promise<void> {
  const report = await readState({
    url: urlOf(environment),
    environment: values.environment ?? "",
    ...foldersOf(values),
    waitSeconds: 0,
    plan: true,
  });
  console.out(`environment    ${report.environment ?? "(none written yet)"}`);
  for (const row of report.already) {
    console.out(
      `applied        ${row.source} ${String(row.number).padStart(4, "0")}_${row.name}` +
        (row.state === "started" ? "  (started, and did not end)" : ""),
    );
  }
  for (const file of report.pending) console.out(`missing        ${shown(file)}`);
  if (report.pending.length === 0) console.out("nothing is missing");
}

/**
 * The program. It answers the code the process leaves with, and writes nothing that could
 * carry the address: what the driver said stays in the `cause` of the error, which is not
 * written here.
 */
export async function main(
  argv: readonly string[],
  console: Console,
  environment: Environment,
): Promise<number> {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        environment: { type: "string" },
        dir: { type: "string" },
        wait: { type: "string" },
        plan: { type: "boolean" },
        users: { type: "string" },
        app: { type: "string" },
        framework: { type: "string" },
        across: { type: "string" },
        help: { type: "boolean" },
      },
    }));
  } catch (cause) {
    console.err(`invalid_argument: ${(cause as Error).message}`);
    return 2;
  }

  const command = positionals[0];
  if (values.help === true || command === undefined) {
    console.out(USAGE);
    return command === undefined && values.help !== true ? 2 : 0;
  }

  try {
    switch (command) {
      case "migrate":
        await runMigrate(values, environment, console);
        return 0;
      case "status":
        await runStatus(values, environment, console);
        return 0;
      case "add-d1":
        if (values.dir === undefined) {
          invalid("dir_missing", "add-d1 --dir <folder> says where Wrangler reads from.");
        }
        addToD1(values.dir, console);
        return 0;
      case "environment-d1":
        console.out(environmentSql(nameOf(values.environment)));
        return 0;
      default:
        console.err(`invalid_argument: there is no command ${command}.`);
        console.out(USAGE);
        return 2;
    }
  } catch (cause) {
    if (isAppError(cause)) {
      console.err(`${cause.code}: ${cause.message}`);
      return 1;
    }
    throw cause;
  }
}
