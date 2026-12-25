/**
 * Starts the proxy in front of Postgres, once, before any test runs.
 *
 * A test in the Workers runtime cannot open a socket of the host, and the Hyperdrive
 * binding it uses is written in `vitest.config.ts`, which is read before this. So the
 * proxy listens on the ports of `where.ts`, and the tests reach it there.
 *
 * What is missing is said by `needs.ts`, for every address this package needs and not
 * for Postgres alone. Failing on it in CI is of the file that needs it: this runs for
 * every job, and a job that runs another package alone has no database and is right.
 */
import { fileURLToPath } from "node:url";
import pg from "pg";
import { readMigrations } from "../../src/program/migrations.js";
import { migrate } from "../../src/program/runner.js";
import { tellWhatIsMissing } from "./needs.js";
import { watchPostgres } from "./proxy.js";
import type { Watching } from "./proxy.js";
import {
  CONTROL_PORT,
  DATABASE,
  PROXY_PORT,
  WORKERS_DATABASE_NAME,
  WORKERS_PASSWORD,
  WORKERS_USERS,
  workersAddress,
} from "./where.js";
import { folderOf } from "./postgres.js";

let watching: Watching | undefined;

const FRAMEWORK = fileURLToPath(new URL("../../migrations/postgres", import.meta.url));

/**
 * The one table the Workers suite works on, and it belongs to no customer.
 *
 * What that suite proves is the runtime — one connection per context, a connection closed
 * when the context ends, a limit Hyperdrive will not take. A customer in each of those
 * would be noise, so the table is shared the way a project shares reference data and the
 * store is told it has no customer.
 */
// And nothing is granted to `framework`: that user reads the tables of the framework and
// is denied in those of the project, which the start now reads and refuses. It was granted
// here first, and the start said so by name on the first run.
const THE_WORKER_TABLE = {
  "0001_note_of_worker.sql":
    "create table note_of_worker (id text primary key, text text not null);\n" +
    "select framework_share('note_of_worker');\n" +
    "do $$ begin\n" +
    "  execute format('grant insert, update, delete on note_of_worker to %I', " +
    "framework_user('app'));\n" +
    "  execute format('grant insert, update, delete on note_of_worker to %I', " +
    "framework_user('across'));\n" +
    "end $$;\n",
};

async function onTheServer(sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: DATABASE as string });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/**
 * The database the Workers suite is served from, built before anything runs.
 *
 * A test in that runtime cannot make one: it has no socket of the host, no file system
 * and no `pg` that speaks to a server it was not handed. `vitest.config.ts` is read before
 * this and writes the Hyperdrive bindings, so the addresses are worked out in `where.ts`
 * and what they point at is made here.
 *
 * Built every run, from nothing. A database left behind by a run that was killed would
 * otherwise be served with whatever it had in it, including a table somebody's older
 * migration made.
 */
async function buildTheWorkersDatabase(): Promise<void> {
  await onTheServer(`drop database if exists ${WORKERS_DATABASE_NAME} with (force)`);
  await onTheServer(`create database ${WORKERS_DATABASE_NAME}`);
  for (const role of Object.values(WORKERS_USERS)) {
    await onTheServer(
      `do $$ begin
         if not exists (select 1 from pg_roles where rolname = '${role}') then
           execute format('create role %I login password %L nobypassrls',
                          '${role}', '${WORKERS_PASSWORD}');
         end if;
       end $$`,
    );
  }
  await migrate({
    url: workersAddress() as string,
    environment: "test",
    framework: readMigrations(FRAMEWORK, "framework"),
    project: readMigrations(folderOf({ ...THE_WORKER_TABLE }), "project"),
    waitSeconds: 30,
    plan: false,
    users: { mode: "apart", ...WORKERS_USERS },
  });
}

export async function setup(): Promise<void> {
  tellWhatIsMissing();
  if (DATABASE === undefined) return;
  await buildTheWorkersDatabase();
  watching = await watchPostgres({
    to: workersAddress("app") as string,
    port: PROXY_PORT,
    controlPort: CONTROL_PORT,
  });
}

export async function teardown(): Promise<void> {
  await watching?.close();
  watching = undefined;
  if (DATABASE === undefined) return;
  await onTheServer(`drop database if exists ${WORKERS_DATABASE_NAME} with (force)`);
  for (const role of Object.values(WORKERS_USERS)) {
    await onTheServer(`drop role if exists ${role}`);
  }
}
