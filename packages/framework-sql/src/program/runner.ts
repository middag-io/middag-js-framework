/**
 * The runner of migrations. It has its own way to the database, straight to Postgres with
 * `pg.Client` and the credential of the owner, and shares nothing with the client of the
 * service: the owner is another user, the lock is of the session, and a migration is not
 * held by the limits of time that every transaction of the service carries.
 */
import { AppError, isAppError } from "@middag-io/framework";
import pg from "pg";
import type { MigrationFile, Source } from "./migrations.js";

/**
 * The key of the advisory lock: the first eight bytes of the SHA-256 of
 * `middag-io/framework-sql/migrate`, read as two signed 32-bit numbers. It is written here
 * rather than computed so that reading the code tells you the key a `pg_locks` shows, and
 * it is exported so that a test can take it and prove that a second runner waits.
 */
export const LOCK: { readonly classid: number; readonly objid: number } = {
  classid: -261815301,
  objid: 325301987,
};

/** Postgres says this when a key is already taken. */
const UNIQUE_VIOLATION = "23505";

/** And this when a column asked for is not there. */
const UNDEFINED_COLUMN = "42703";

/** How often the wait for the lock asks again. */
const RETRY_MS = 200;

/** A row of `framework_migration`. */
export interface AppliedMigration {
  readonly source: Source;
  readonly number: number;
  readonly name: string;
  readonly sha256: string;
  readonly state: "started" | "done";
}

/**
 * The users of the database, as the first run is told them. `users.sql` takes their names
 * as arguments, so this framework does not know them: they are written once, into
 * `framework_setting`, and `framework_user()` is how a migration of the project asks.
 */
export interface Users {
  readonly mode: "apart" | "same_user";
  readonly app: string;
  readonly framework: string;
  readonly across: string;
}

/** What a run did, or would do. The environment is absent until a name was written. */
export interface MigrationReport {
  readonly applied: readonly MigrationFile[];
  readonly pending: readonly MigrationFile[];
  readonly already: readonly AppliedMigration[];
  readonly environment: string | undefined;
}

/**
 * What a `migrate` that applied its files answers. The environment is a name and not
 * `undefined`: the last thing such a run does is write it and read it back, and it fails
 * when the two differ. A `--plan` answers the shape above, because it writes nothing.
 */
export interface MigrationDone extends MigrationReport {
  readonly environment: string;
}

/** What the runner needs. The address never arrives as an argument of the program. */
export interface RunnerOptions {
  readonly url: string;
  readonly environment: string;
  readonly framework: readonly MigrationFile[];
  readonly project: readonly MigrationFile[];
  /** How long to wait for another runner to finish, in seconds. */
  readonly waitSeconds: number;
  /** Says what would run and changes nothing, not even the ledger. */
  readonly plan: boolean;
  /** Written on the first run, and compared on every one after it. */
  readonly users?: Users | undefined;
  /**
   * Internal, and not an argument of the program: it turns the lock off so that a test can
   * prove that the ledger alone already stops a file from running twice. Nothing but a
   * test has a reason to pass it.
   */
  readonly lock?: boolean;
}

type Client = pg.Client;

/**
 * Wraps what the driver throws, so that the address — which carries the password of the
 * owner — never reaches a message. What the driver said stays in `cause`, which `toJSON`
 * of an `AppError` does not write.
 */
function unreachable(cause: unknown): unknown {
  // Already named — a role at its limit of connections, say, which `connect` named when
  // the second one was refused. Wrapping it again would say less than it already says.
  if (isAppError(cause)) return cause;
  return new AppError({
    kind: "dependency_failed",
    code: "database_unavailable",
    message: "The database of DATABASE_OWNER_URL did not answer.",
    cause,
  });
}

/**
 * Closes, and says nothing when closing is what failed. A connection that will not close
 * has nothing left to tell the caller, who is already leaving or already failing; what
 * must not happen is that it takes the place of the reason they are leaving.
 *
 * Exported because this is the one path of the runner that swallows a failure on purpose,
 * and a path that swallows one is a path a test has to walk.
 */
export async function shut(client: { end: () => Promise<unknown> }): Promise<void> {
  try {
    await client.end();
  } catch {
    // On purpose: see above.
  }
}

/** The same, for the `rollback` that follows a file that failed. */
async function rollback(client: Client): Promise<void> {
  try {
    await client.query("rollback");
  } catch {
    // On purpose: the error of the file is the one worth having.
  }
}

async function connect(url: string): Promise<Client> {
  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
  } catch (cause) {
    await shut(client);
    throw unreachable(cause);
  }
  return client;
}

async function one<Row extends pg.QueryResultRow>(
  client: Client,
  sql: string,
  values: readonly unknown[] = [],
) {
  const answer = await client.query<Row>(sql, [...values]);
  return answer.rows[0];
}

/**
 * Whether this address reaches Postgres itself, or a pool that hands a session to whoever
 * asks next.
 *
 * It opens two connections. The first reads its backend and waits; the second opens a
 * transaction and reads its own; then the first reads again, with that transaction still
 * open. Straight to Postgres the two backends are different and the first does not change.
 * Anything else is a pool.
 *
 * Reading the backend twice on one connection proves nothing: a client alone in a pool
 * receives the same one every time.
 *
 * This is the only guard there is against a pool of transactions, and the check before
 * each file is not a second one. Measured against PgBouncer 1.26.2 in `transaction` mode:
 * two clients share one backend, `pg_try_advisory_lock` answers true to **both** — the
 * second is the same session asking again, and the lock is reentrant — and the check that
 * the lock is still ours answers true to both as well, because both are that one backend.
 * A pool in `session` mode keeps the session, passes here, and keeps the lock; that is why
 * this refuses a pool of transactions and not every pool.
 */
export async function reachesPostgresItself(url: string): Promise<boolean> {
  const first = await connect(url);
  let second: Client | undefined;
  try {
    second = await connect(url);
    const before = (await one<{ pid: number }>(first, "select pg_backend_pid() as pid"))?.pid;
    await second.query("begin");
    const other = (await one<{ pid: number }>(second, "select pg_backend_pid() as pid"))?.pid;
    const after = (await one<{ pid: number }>(first, "select pg_backend_pid() as pid"))?.pid;
    await second.query("rollback");
    return before !== undefined && before !== other && before === after;
  } catch (cause) {
    throw unreachable(cause);
  } finally {
    await shut(first);
    if (second !== undefined) await shut(second);
  }
}

/** Holds the lock, and knows which backend took it. */
interface Held {
  readonly pid: number;
}

async function take(client: Client, waitSeconds: number): Promise<Held> {
  const until = Date.now() + waitSeconds * 1000;
  for (;;) {
    const got = await one<{ ok: boolean }>(
      client,
      "select pg_try_advisory_lock($1::int, $2::int) as ok",
      [LOCK.classid, LOCK.objid],
    );
    if (got?.ok === true) {
      const pid = (await one<{ pid: number }>(client, "select pg_backend_pid() as pid"))?.pid;
      return { pid: pid as number };
    }
    if (Date.now() >= until) {
      throw new AppError({
        kind: "conflict",
        code: "migration_running",
        message: `Another runner holds the lock, and ${waitSeconds}s were not enough.`,
      });
    }
    await new Promise((wake) => setTimeout(wake, RETRY_MS));
  }
}

/**
 * Before each file: the lock is still granted to this backend, and the backend is the one
 * that took it. The second half is what a pool that swapped the session under us fails,
 * and the first half alone would not see.
 */
async function stillOurs(client: Client, held: Held, file: string): Promise<void> {
  const row = await one<{ pid: number; held: string }>(
    client,
    `select pg_backend_pid() as pid,
            (select count(*) from pg_locks
              where locktype = 'advisory' and classid = $1 and objid = $2
                and pid = pg_backend_pid() and granted) as held`,
    [LOCK.classid, LOCK.objid],
  );
  if (row?.pid !== held.pid || Number(row.held) !== 1) {
    throw new AppError({
      kind: "conflict",
      code: "migration_running",
      message: `The lock was no longer held by this session, and ${file} did not run.`,
    });
  }
}

/** The rows of the ledger, or nothing when the ledger is not there yet. */
async function readLedger(client: Client): Promise<readonly AppliedMigration[] | undefined> {
  const there = await one<{ there: boolean }>(
    client,
    "select to_regclass('framework_migration') is not null as there",
  );
  if (there?.there !== true) return undefined;
  try {
    const rows = await client.query<AppliedMigration>(
      "select source, number, name, sha256, state from framework_migration order by source, number",
    );
    return rows.rows;
  } catch (cause) {
    // A table of that name with other columns is a table somebody else made. Reading it
    // would be reading somebody else's bookkeeping as if it were ours.
    if ((cause as { code?: string }).code === UNDEFINED_COLUMN) {
      throw new AppError({
        kind: "conflict",
        code: "migration_ledger_unknown",
        message:
          "framework_migration is there and is not the table of this runner. Nothing was " +
          "changed.",
        cause,
      });
    }
    throw cause;
  }
}

/** The name this database says it is, or nothing when no name was written yet. */
async function readEnvironment(client: Client): Promise<string | undefined> {
  const there = await one<{ there: boolean }>(
    client,
    "select to_regclass('framework_environment') is not null as there",
  );
  if (there?.there !== true) return undefined;
  const row = await one<{ name: string }>(client, "select name from framework_environment");
  return row?.name;
}

function conflict(code: string, message: string): never {
  throw new AppError({ kind: "conflict", code, message });
}

/**
 * Everything that is read before a file runs. It answers what is still to apply, and
 * refuses what cannot be applied at all, so that a run either starts whole or changes
 * nothing.
 */
export function pendingOf(
  files: readonly MigrationFile[],
  already: readonly AppliedMigration[],
): readonly MigrationFile[] {
  const unfinished = already.find((row) => row.state === "started");
  if (unfinished !== undefined) {
    conflict(
      "migration_unfinished",
      `${unfinished.source} ${String(unfinished.number).padStart(4, "0")}_${unfinished.name} ` +
        `began and did not end. Read what it left, finish it by hand, and then mark its ` +
        `row done — the README says how.`,
    );
  }

  const byKey = new Map(files.map((file) => [`${file.source}/${file.number}`, file]));
  for (const row of already) {
    const file = byKey.get(`${row.source}/${row.number}`);
    if (file === undefined) {
      conflict(
        "migration_missing",
        `${row.source} ${String(row.number).padStart(4, "0")}_${row.name} was applied and ` +
          `its file is no longer there.`,
      );
    }
    if (file.sha256 !== row.sha256 || file.name !== row.name) {
      conflict(
        "migration_changed",
        `${row.source} ${file.file} is not the file that was applied under that number.`,
      );
    }
  }

  const applied = new Set(already.map((row) => `${row.source}/${row.number}`));
  const last = new Map<Source, number>();
  for (const row of already) {
    last.set(row.source, Math.max(last.get(row.source) ?? -1, row.number));
  }

  const pending = files.filter((file) => !applied.has(`${file.source}/${file.number}`));
  for (const file of pending) {
    const behind = last.get(file.source);
    if (behind !== undefined && file.number <= behind) {
      conflict(
        "migration_out_of_order",
        `${file.source} ${file.file} is below ${String(behind).padStart(4, "0")}, which is ` +
          `already applied. A migration that arrives late gets a new number.`,
      );
    }
  }
  return pending;
}

/**
 * The row of a file, written before the file runs. When another runner is inside the same
 * file this waits on its row and then fails here, which is where a second application is
 * stopped. It is the ledger that stops it, and not the lock: with the lock turned off this
 * still holds.
 */
async function write(client: Client, file: MigrationFile): Promise<void> {
  try {
    await client.query(
      `insert into framework_migration (source, number, name, sha256, state)
       values ($1, $2, $3, $4, 'started')`,
      [file.source, file.number, file.name, file.sha256],
    );
  } catch (cause) {
    if ((cause as { code?: string }).code === UNIQUE_VIOLATION) {
      throw new AppError({
        kind: "conflict",
        code: "migration_running",
        message: `Another runner applied ${file.source} ${file.file} first, so this one did not.`,
        cause,
      });
    }
    throw cause;
  }
}

async function finish(client: Client, file: MigrationFile): Promise<void> {
  await client.query(
    `update framework_migration set state = 'done', finished_at = now()
      where source = $1 and number = $2`,
    [file.source, file.number],
  );
}

/**
 * What a file that did not run to the end becomes. An error this module already named —
 * another runner that got there first, say — passes through with its own code: a wrapper
 * here would turn every one of them into the same word.
 */
function failed(file: MigrationFile, cause: unknown): unknown {
  if (isAppError(cause)) return cause;
  return new AppError({
    kind: "internal",
    code: "migration_failed",
    message: `${file.source} ${file.file} did not run to the end.`,
    cause,
  });
}

/**
 * One file. Its row is written **before** it runs, and the source and the number are the
 * key, so a second runner that reached the same file waits on that row and then fails on
 * the key, with nothing applied twice. That holds even with the lock turned off.
 *
 * A file inside a transaction leaves nothing of itself when it fails, its row included. A
 * file marked `-- no-transaction` has its row written and committed on its own, so what it
 * leaves behind is a row that says `started`, and the next run stops there.
 */
async function apply(client: Client, file: MigrationFile): Promise<void> {
  if (file.inTransaction) {
    await client.query("begin");
    try {
      await write(client, file);
      await client.query(file.sql);
      await finish(client, file);
      await client.query("commit");
    } catch (cause) {
      await rollback(client);
      throw failed(file, cause);
    }
    return;
  }

  await client.query("begin");
  try {
    await write(client, file);
    await client.query("commit");
  } catch (cause) {
    await rollback(client);
    throw failed(file, cause);
  }
  try {
    await client.query(file.sql);
  } catch (cause) {
    throw failed(file, cause);
  }
  await finish(client, file);
}

/**
 * The ledger itself, which is the one file that cannot be recorded the way the others are:
 * there is no table to write its row in until it has run. It runs only when the table is
 * absent, under the lock, and its row is written after it.
 */
async function bootstrap(client: Client, ledger: MigrationFile): Promise<boolean> {
  await client.query("begin");
  try {
    await client.query(ledger.sql);
    await write(client, ledger);
    await finish(client, ledger);
    await client.query("commit");
    return true;
  } catch (cause) {
    await rollback(client);
    // Another runner made it first. Only a runner with the lock turned off gets here, and
    // the claim this runner makes is that the ledger alone already holds: a race here
    // would make that claim false for the very first file.
    //
    // What two `create table` of one name at one moment answer is not one code: Postgres
    // says `42P07` when it sees the table, and a unique violation on a catalogue index of
    // its own when the two are inside it together. So the question asked is not which
    // code came back, but whether the table is there now; and because the rollback above
    // undoes a `create table` of this transaction, a yes is somebody else's.
    const there = await one<{ there: boolean }>(
      client,
      "select to_regclass('framework_migration') is not null as there",
    );
    if (there?.there === true) return false;
    throw failed(ledger, cause);
  }
}

/** What `framework_setting` is told, by its key. */
function settingsOf(users: Users): readonly (readonly [string, string])[] {
  return [
    ["users", users.mode],
    ["user_app", users.app],
    ["user_framework", users.framework],
    ["user_across", users.across],
  ];
}

/**
 * Writes the users on the first run and compares them on every one after it.
 *
 * It runs **between the files of the framework and those of the project**, and that order
 * is the point: `framework_setting` is made by a file of the framework, and
 * `framework_protect()` — which a migration of the project calls — reads it. Written after
 * the project, it would be written after the first thing that needed it.
 *
 * A name that changed is refused rather than written over. The permissions already given
 * are to the old name, and a second name silently taking its place would leave a database
 * whose tables answer to a user nobody is looking at.
 */
async function settleUsers(client: Client, users: Users): Promise<void> {
  const there = await one<{ there: boolean }>(
    client,
    "select to_regclass('framework_setting') is not null as there",
  );
  if (there?.there !== true) return;

  for (const [key, value] of settingsOf(users)) {
    await client.query(
      "insert into framework_setting (key, value) values ($1, $2) on conflict (key) do nothing",
      [key, value],
    );
  }

  const held = await client.query<{ key: string; value: string }>(
    "select key, value from framework_setting where key = any($1::text[])",
    [settingsOf(users).map(([key]) => key)],
  );
  const now = new Map(held.rows.map((row) => [row.key, row.value]));
  const changed = settingsOf(users)
    .filter(([key, value]) => now.get(key) !== value)
    .map(([key]) => key);

  if (changed.length > 0) {
    conflict(
      "database_users_changed",
      `This database was set up with other users, and these are not them: ${changed.join(", ")}. ` +
        "The permissions it already gave are to the names it was set up with.",
    );
  }
}

/**
 * Calls `framework_settle()`, and says nothing if this database has no such function.
 *
 * Only where the runner was told the users. Everything it does needs a name:
 * `framework_user('app')` raises where nobody has been told one, which is the right
 * answer to a permission asked for nobody in particular, and a reason to not ask rather
 * than a failure to let through.
 *
 * A database whose files of the framework are older than this runner has none, and that
 * is a database this runner is about to bring forward rather than one to refuse: the
 * function arrives with `0007`, in the same run. Asking the catalogue first is a line, and
 * reading the failure of a missing function out of a driver is a guess.
 */
async function settle(client: Client, users: Users): Promise<void> {
  const there = await one<{ there: boolean }>(
    client,
    "select to_regproc('framework_settle') is not null as there",
  );
  if (there?.there !== true) return;

  // A role that is not there is said by name, and not left as the driver's own line.
  //
  // This is the first thing the runner does that needs the roles to exist and not only to
  // be named: before it, `--users` wrote three names into `framework_setting` and a
  // database whose `users.sql` had never been run went on and failed later, in a migration
  // of the project, at whichever `framework_protect` came first. `users.sql` runs once per
  // environment **before the first migration**, and this is where that order is checked.
  const missing = await client.query<{ name: string }>(
    `select name from unnest($1::text[]) as wanted(name)
      where not exists (select 1 from pg_roles where rolname = wanted.name)`,
    [[...new Set([users.app, users.framework, users.across])]],
  );
  if (missing.rows.length > 0) {
    conflict(
      "database_users_missing",
      `This database has no role called ${missing.rows.map((row) => row.name).join(", ")}. ` +
        "`users.sql` makes the users, once for each environment, before the first migration.",
    );
  }

  await client.query("select framework_settle()");
}

function ledgerOf(framework: readonly MigrationFile[]): MigrationFile {
  const ledger = framework[0];
  if (ledger === undefined || ledger.number !== 0) {
    throw new AppError({
      kind: "internal",
      code: "migration_ledger_missing",
      message: "The first file of the framework is the ledger, and it was not there.",
    });
  }
  return ledger;
}

/**
 * Reads what a database is, and what is still to apply, and changes nothing.
 *
 * It refuses nothing, which is the difference between it and `migrate`. A file that
 * changed, a number out of order, a row that says a file began and did not end: `status`
 * is where somebody goes to find out that one of those happened, so it lists what is
 * there and lets the reader see it. A `status` that refused to answer because the
 * database is in a bad state would be a `status` that is quiet exactly when it is needed.
 */
export async function readState(options: RunnerOptions): Promise<MigrationReport> {
  const client = await connect(options.url);
  try {
    const already = (await readLedger(client)) ?? [];
    const applied = new Set(already.map((row) => `${row.source}/${row.number}`));
    const files = [...options.framework, ...options.project];
    const environment = await readEnvironment(client);
    return {
      applied: [],
      pending: files.filter((file) => !applied.has(`${file.source}/${file.number}`)),
      already,
      environment,
    };
  } finally {
    await shut(client);
  }
}

/**
 * Applies what is missing. The order is the files of the framework first, then those of
 * the project, each by its number.
 */
export async function migrate(options: RunnerOptions): Promise<MigrationReport | MigrationDone> {
  // Before anything is opened: a folder of the framework that does not start with the
  // ledger is refused here, where there is no connection yet to leave behind.
  const ledger = ledgerOf(options.framework);

  if (!(await reachesPostgresItself(options.url))) {
    throw new AppError({
      kind: "not_configured",
      code: "migration_pool_refused",
      message:
        "DATABASE_OWNER_URL does not reach Postgres itself. The lock of this runner is a " +
        "lock of the session, and a pool that hands the session to the next client gives " +
        "the same lock to two runners at once. Point it straight at the database.",
    });
  }

  const client = await connect(options.url);
  const files = [...options.framework, ...options.project];
  try {
    const held = options.lock === false ? undefined : await take(client, options.waitSeconds);

    const before = await readEnvironment(client);
    if (before !== undefined && before !== options.environment) {
      conflict(
        "environment_mismatch",
        `This database says it is another environment. Nothing was changed.`,
      );
    }

    let already = await readLedger(client);
    if (options.plan) {
      return {
        applied: [],
        pending: pendingOf(files, already ?? []),
        already: already ?? [],
        environment: before,
      };
    }

    const applied: MigrationFile[] = [];
    if (already === undefined) {
      if (held !== undefined) await stillOurs(client, held, ledger.file);
      if (await bootstrap(client, ledger)) applied.push(ledger);
      already = (await readLedger(client)) as readonly AppliedMigration[];
    } else if (!already.some((row) => row.source === "framework" && row.number === 0)) {
      conflict(
        "migration_ledger_unknown",
        "framework_migration is there and holds no row of its own, so it was not made by " +
          "this runner. Nothing was changed.",
      );
    }

    const pending = pendingOf(files, already);
    // The framework first, then the users it was told, then the project: a migration of
    // the project that calls `framework_protect()` reads the users, and reading them
    // before they are there is the one order that cannot work.
    for (const file of pending.filter((one) => one.source === "framework")) {
      if (held !== undefined) await stillOurs(client, held, file.file);
      await apply(client, file);
      applied.push(file);
    }
    if (options.users !== undefined) await settleUsers(client, options.users);
    // `force row level security` holds for the owner, and the owner is who runs this.
    // Without the mark, a protected table refuses an insert outright and lets an `update`
    // change nothing while saying nothing — measured, and in **both** modes, not only
    // where there is one user. The mark says what this connection is, and the policy that
    // listens is made for this role alone.
    //
    // **In the connection, and not with `set local`.** A file whose first line is
    // `-- no-transaction` runs outside one, and a `set local` there is gone before its
    // first statement. This connection belongs to `migrate` and to nothing else.
    await client.query("select set_config('framework.migration', 'yes', false)");
    // And now that the users are written and the mark is set, everything the framework
    // could not do to its own tables from inside a file of the framework.
    //
    // `framework_settle()` gives the access table of middag-io/middag-js-framework#19 its
    // policy and its grants, and gives `across` what middag-io/middag-js-framework#18 says
    // it has. Both were promised in the comments of `0005` and of `users.sql`, and until
    // this line neither happened: the user `framework` exists to read one table and could
    // not read a row of it, and `customers.across()` was refused by every table it asked.
    //
    // It runs **after** the mark, not before: `framework_internal` forces row-level
    // security on the table it protects, and the owner is held by that from the statement
    // after it.
    if (options.users !== undefined) await settle(client, options.users);
    for (const file of pending.filter((one) => one.source === "project")) {
      if (held !== undefined) await stillOurs(client, held, file.file);
      await apply(client, file);
      applied.push(file);
    }

    await client.query(
      `insert into framework_environment (name) values ($1)
       on conflict (one_row) do nothing`,
      [options.environment],
    );
    const environment = await readEnvironment(client);
    if (environment !== options.environment) {
      conflict(
        "environment_mismatch",
        "Another runner wrote another name for this environment while this one ran.",
      );
    }

    return { applied, pending, already, environment };
  } finally {
    await shut(client);
  }
}
