/**
 * What the tests of the runner need: a database of their own, folders of migrations, and
 * a pool that does not keep the session.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";

/** The address of the Postgres the tests run against, or nothing. */
export function postgresAddress(): string | undefined {
  const url = process.env["TEST_POSTGRES_URL"];
  return url === undefined || url === "" ? undefined : url;
}

/** In the CI a missing address is a failure, and anywhere else it is a file not run. */
export function requiredHere(what: string, file: string): never | void {
  if (process.env["CI"] !== undefined) {
    throw new Error(`${file} needs ${what}, and in the CI that is a failure, not a skip.`);
  }
  console.log(`skipped ${file}: it needs ${what}.`);
}

let made = 0;

/** A database of its own, dropped at the end of the test that asked for it. */
export async function freshDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const admin = postgresAddress() as string;
  const name = `framework_sql_${process.pid}_${made++}`;
  const client = new pg.Client({ connectionString: admin });
  await client.connect();
  await client.query(`create database ${name}`);
  await client.end();

  const url = new URL(admin);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    drop: async () => {
      const back = new pg.Client({ connectionString: admin });
      await back.connect();
      await back.query(`drop database if exists ${name} with (force)`);
      await back.end();
    },
  };
}

/** Everything the database holds, so that a test can say it did not change. */
export async function tablesOf(url: string): Promise<readonly string[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const rows = await client.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public' order by 1",
    );
    return rows.rows.map((row) => row.table_name);
  } finally {
    await client.end();
  }
}

/** Runs one statement and answers its rows, for a test that looks at what was applied. */
export async function ask<Row extends pg.QueryResultRow>(
  url: string,
  sql: string,
): Promise<readonly Row[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<Row>(sql)).rows;
  } finally {
    await client.end();
  }
}

/** A folder of migrations of the project, written for one test. */
export function folderOf(files: Readonly<Record<string, string>>): string {
  const folder = mkdtempSync(join(tmpdir(), "framework-sql-"));
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(folder, name), sql);
  return folder;
}

/**
 * The pool the tests measure against, pinned exactly: what a pool does to a session is the
 * whole point here, and a tag that moved would change the measurement without saying so.
 */
export const POOL_IMAGE = "edoburu/pgbouncer:v1.26.2-p0";

/** Whether there is a docker here to start a pool with. */
export function hasDocker(): boolean {
  try {
    execFileSync("docker", ["version", "--format", "{{.Server.Os}}"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

function docker(args: readonly string[]): string {
  return execFileSync("docker", [...args], { stdio: "pipe" })
    .toString()
    .trim();
}

/**
 * A PgBouncer in front of the database, in the mode asked for. The test starts it, because
 * what it has to prove is what a real pool does to a session, and nothing written here
 * could stand in for that.
 *
 * `transaction` is the one that has to be refused: it gives the session of one client to
 * another between transactions. `session` is the one that has to be accepted, and without
 * it a runner that refused every PgBouncer would pass just the same.
 */
export async function pgBouncer(
  mode: "transaction" | "session",
): Promise<{ url: string; stop: () => void }> {
  const upstream = new URL(postgresAddress() as string);
  const folder = mkdtempSync(join(tmpdir(), "pgbouncer-"));
  const loopback = upstream.hostname === "127.0.0.1" || upstream.hostname === "localhost";
  const host = loopback ? "host.docker.internal" : upstream.hostname;

  writeFileSync(
    join(folder, "pgbouncer.ini"),
    [
      "[databases]",
      // `*` so that the database a test made for itself goes through as well, and the
      // pool is in front of whichever one the test asks for.
      `* = host=${host} port=${upstream.port || "5432"} ` +
        `user=${decodeURIComponent(upstream.username)} ` +
        `password=${decodeURIComponent(upstream.password)}`,
      "",
      "[pgbouncer]",
      "listen_addr = 0.0.0.0",
      "listen_port = 6432",
      "auth_type = trust",
      "auth_file = /etc/pgbouncer/userlist.txt",
      `pool_mode = ${mode}`,
      "max_client_conn = 50",
      "default_pool_size = 20",
      // Empty, and nobody else in it: the pool that hides the problem.
      "min_pool_size = 0",
      "reserve_pool_size = 0",
      "ignore_startup_parameters = extra_float_digits,options",
      "logfile = /dev/stdout",
      "",
    ].join("\n"),
  );
  writeFileSync(join(folder, "userlist.txt"), `"${decodeURIComponent(upstream.username)}" ""\n`);

  const name = `framework-sql-pgbouncer-${process.pid}-${mode}`;
  docker(["rm", "-f", name]);
  docker([
    "run",
    "-d",
    "--name",
    name,
    "--add-host",
    "host.docker.internal:host-gateway",
    "-p",
    "127.0.0.1:0:6432",
    "-v",
    `${join(folder, "pgbouncer.ini")}:/etc/pgbouncer/pgbouncer.ini:ro`,
    "-v",
    `${join(folder, "userlist.txt")}:/etc/pgbouncer/userlist.txt:ro`,
    POOL_IMAGE,
  ]);
  const port = docker(["port", name, "6432/tcp"]).split("\n")[0]?.split(":").pop() as string;

  const url = new URL(upstream.toString());
  url.hostname = "127.0.0.1";
  url.port = port;
  url.password = "";

  const stop = (): void => {
    docker(["rm", "-f", name]);
  };

  for (let tries = 0; tries < 60; tries++) {
    const client = new pg.Client({ connectionString: url.toString() });
    try {
      await client.connect();
      await client.query("select 1");
      await client.end();
      return { url: url.toString(), stop };
    } catch {
      await client.end().catch(() => undefined);
      await new Promise((wake) => setTimeout(wake, 250));
    }
  }
  stop();
  throw new Error("PgBouncer did not answer.");
}
