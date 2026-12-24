/**
 * The database of a run, built the way the `README.md` of `@middag-io/framework-sql`
 * tells a project to build one — with the files the package publishes, and not with
 * anything written here.
 *
 *   1. the administrator makes the database;
 *   2. the administrator runs `users.sql` of the installed package, once, which makes the
 *      four users and takes `connect` away from everybody else;
 *   3. the administrator gives the three users of the service a password of this run;
 *   4. the database is handed to its owner, and the migrations run as the owner, through
 *      the program the package publishes: those of the framework first and then those of
 *      the proof.
 *
 * Every name carries the prefix of the run, the database included, so that `down` takes
 * exactly what this run made and `check` can say that nothing is left.
 *
 * The passwords are made here, for this run, and are never written down: they are held in
 * the boxes of `secrets.mjs`, they reach `psql` through `PGPASSWORD` of its environment
 * and the Worker through the connection strings of its bindings, and the guard on the
 * output would catch a line that carried one.
 *
 * `psql` and not a driver, for the two steps above that are `psql`'s: `users.sql` is a
 * script of `psql`, with `\if` and `\gexec` in it, so `psql` has to be there anyway and a
 * second way in would be a second thing to be wrong.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { hidden } from "./secrets.mjs";

/** The users of one run, and the database they live in. All of them carry the prefix. */
export function namesOf(prefix) {
  return {
    database: prefix,
    owner: `${prefix}_owner`,
    app: `${prefix}_app`,
    framework: `${prefix}_framework`,
    across: `${prefix}_across`,
  };
}

/** Every name a run of this prefix makes, for the step that refuses to write over one. */
export function everythingNamed(prefix) {
  const names = namesOf(prefix);
  return [names.database, names.owner, names.app, names.framework, names.across];
}

/** A password of this run: long, made here, and gone with the run. */
export function aPassword() {
  return hidden(`${randomUUID()}${randomUUID()}`.replaceAll("-", ""));
}

/** The address of one user of that database, built from the address of the administrator. */
export function addressOf(administrator, user, password, database) {
  const where = new URL(administrator.reveal());
  where.username = user;
  where.password = password.reveal();
  where.pathname = `/${database}`;
  return hidden(where.toString());
}

/**
 * What `psql` is given: everything but the password on the command line, and the password
 * in the environment, where `ps` does not read it.
 */
export function whereAndWho(address) {
  const where = new URL(address.reveal());
  return {
    args: [
      "--host",
      where.hostname,
      "--port",
      where.port === "" ? "5432" : where.port,
      "--username",
      decodeURIComponent(where.username),
      "--dbname",
      where.pathname.replace(/^\//, ""),
    ],
    password: decodeURIComponent(where.password),
  };
}

/** Runs `psql` and answers what it wrote. Everything it says of itself, it says. */
export function psql(address, args) {
  const { args: how, password } = whereAndWho(address);
  const done = spawnSync("psql", ["--no-psqlrc", "-v", "ON_ERROR_STOP=1", ...how, ...args], {
    encoding: "utf8",
    env: { ...process.env, PGPASSWORD: password },
  });
  if (done.status !== 0) {
    throw new Error(`psql left with ${done.status}: ${done.stderr || done.stdout}`);
  }
  return done.stdout ?? "";
}

/** One statement, and its answer without a header or a frame around it. */
export function asking(address, sql) {
  return psql(address, ["-qtAc", sql]).trim();
}

/**
 * The databases and the roles of this server, in full. What of them belongs to a prefix
 * is decided by `names.mjs` and never by a `like` in the statement: the server answers
 * what it has, and this program says which of it is its own.
 */
export function whatIsThere(administrator) {
  const databases = asking(
    administrator,
    "select datname from pg_database where not datistemplate",
  );
  const roles = asking(administrator, "select rolname from pg_roles");
  return [...databases.split("\n"), ...roles.split("\n")]
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Makes the database, the users and the tables, and answers the addresses of the three
 * users of the service.
 *
 * `usersSql` is the path of `users.sql` **inside the staged folder**, so what runs is the
 * file the package published and not the one in the working tree.
 */
export function makeTheDatabase({ administrator, prefix, usersSql, console }) {
  const names = namesOf(prefix);
  const passwords = {
    app: aPassword(),
    framework: aPassword(),
    across: aPassword(),
    owner: aPassword(),
  };

  console.out(`making the database ${names.database}`);
  asking(administrator, `create database ${names.database}`);

  const inside = addressOf(
    administrator,
    decodeURIComponent(new URL(administrator.reveal()).username),
    hidden(decodeURIComponent(new URL(administrator.reveal()).password)),
    names.database,
  );

  console.out("running users.sql of the installed package, as the administrator");
  psql(inside, [
    "-v",
    `app=${names.app}`,
    "-v",
    `framework=${names.framework}`,
    "-v",
    `across=${names.across}`,
    "-v",
    `owner=${names.owner}`,
    "-f",
    usersSql,
  ]);

  // `users.sql` makes no password on purpose — it writes none to a file, a history or a
  // log of the server. The ones of this run are made here and go nowhere else either.
  for (const [who, password] of Object.entries(passwords)) {
    asking(inside, `alter role ${names[who]} password '${password.reveal()}'`);
  }
  asking(inside, `alter database ${names.database} owner to ${names.owner}`);

  return {
    names,
    owner: addressOf(administrator, names.owner, passwords.owner, names.database),
    app: addressOf(administrator, names.app, passwords.app, names.database),
    framework: addressOf(administrator, names.framework, passwords.framework, names.database),
    across: addressOf(administrator, names.across, passwords.across, names.database),
  };
}

/**
 * Runs the migrations with the program the package publishes, as the owner.
 *
 * The address goes to it in `DATABASE_OWNER_URL`, which is where that program reads it
 * and the one place it accepts: `the address of the database is the environment variable
 * DATABASE_OWNER_URL, and never an argument`.
 */
export function migrate({ program, owner, names, folder, environment = "proof", console }) {
  const done = spawnSync(
    program,
    [
      "migrate",
      "--environment",
      environment,
      "--dir",
      folder,
      "--users",
      "apart",
      "--app",
      names.app,
      "--framework",
      names.framework,
      "--across",
      names.across,
    ],
    { encoding: "utf8", env: { ...process.env, DATABASE_OWNER_URL: owner.reveal() } },
  );
  if (done.status !== 0) {
    throw new Error(
      `framework-sql migrate left with ${done.status}: ${done.stderr || done.stdout}`,
    );
  }
  for (const line of (done.stdout ?? "").split("\n").filter((one) => one.trim().length > 0)) {
    console.out(`migrate: ${line.trim()}`);
  }
}

/** Puts the row of the table that belongs to nobody there, which only the owner may write. */
export function seed(owner) {
  asking(
    owner,
    "insert into catalogue (id, name) values ('p1', 'the plan') on conflict do nothing",
  );
}

/**
 * Takes away exactly the names it is given, each one for what it is.
 *
 * What a name is, is read from the catalogue and never guessed from its shape: `down`
 * removes what this run made, and a `drop database` aimed at something that turned out to
 * be a role would be a sentence this program cannot take back.
 */
export function removeNamed({ administrator, names }) {
  const databases = new Set(
    asking(administrator, "select datname from pg_database")
      .split("\n")
      .map((line) => line.trim()),
  );
  const roles = new Set(
    asking(administrator, "select rolname from pg_roles")
      .split("\n")
      .map((line) => line.trim()),
  );
  const removed = [];
  // The database first: a role that owns one cannot be dropped while it is there.
  for (const name of names.filter((one) => databases.has(one))) {
    asking(administrator, `drop database ${name} with (force)`);
    removed.push(name);
  }
  for (const name of names.filter((one) => roles.has(one) && !databases.has(one))) {
    asking(administrator, `drop role ${name}`);
    removed.push(name);
  }
  return removed;
}

/**
 * How many connections the database counts for the users of this run.
 *
 * Read from the database and never from what the Worker believes it opened: the whole
 * question of the second check of the proof is whether something between the two is
 * holding connections.
 */
export function connectionsOf(administrator, names) {
  const counted = asking(
    administrator,
    `select count(*) from pg_stat_activity where usename in ('${names.app}', '${names.framework}', '${names.across}')`,
  );
  return Number(counted);
}
