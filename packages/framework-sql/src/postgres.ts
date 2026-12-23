/**
 * The client on Postgres.
 *
 * Kysely builds the query and its types stay in sight; what runs one is here. The whole
 * file turns on one idea: **the limit of time is of the transaction, and not of each
 * statement**. Three statements, each one comfortably inside the limit, are together over
 * it, and a limit that only ever looked at one statement would let that transaction hold a
 * connection for as long as it liked.
 */
import { Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from "kysely";
import type { Compilable, CompiledQuery, Driver, InferResult } from "kysely";
import { Pool } from "pg";
import type { PoolClient } from "pg";
import { AppError } from "@middag-io/framework";
import type { HealthCheck, HealthStatus } from "@middag-io/framework";
import type { Database, PostgresDatabase, Statement, StoreOptions } from "./client.js";
import { failureOf } from "./failures.js";
import type { When } from "./failures.js";
import { heldStep, stepOf } from "./statements.js";

/** One `Pool` for each address in the process, as middag-io/middag-js-framework#13 asks. */
const pools = new Map<string, Pool>();

/** The pool of an address, made once. */
export function poolFor(address: string, make: (address: string) => Pool = defaultPool): Pool {
  const already = pools.get(address);
  if (already !== undefined) return already;
  const made = make(address);
  pools.set(address, made);
  return made;
}

function defaultPool(address: string): Pool {
  const pool = new Pool({ connectionString: address });
  // Without this, a connection that dies while it sits in the pool takes the process with
  // it: `pg` emits `error` on the pool and an unheard `error` of an `EventEmitter` throws.
  pool.on("error", () => undefined);
  return pool;
}

/** For a test, and for a process that is shutting down. */
export async function closePools(): Promise<void> {
  const open = [...pools.values()];
  pools.clear();
  await Promise.allSettled(open.map(async (pool) => pool.end()));
}

/**
 * A driver that refuses to run anything.
 *
 * Every builder Kysely hands back carries an `execute()` of its own. Wired to a real
 * driver, `database.query.selectFrom("note").execute()` runs — and runs **outside**
 * everything this client is for: no limit of time, no transaction, no reading of the
 * error, and from middag-io/middag-js-framework#15 no filter by customer. One door that
 * works and one that quietly does less is worse than no door: the one that does less is
 * the shorter thing to write.
 *
 * So Kysely here only ever compiles. Asking it to run fails, loudly, with what to write
 * instead.
 */
function refusesToRun(): Driver {
  const refuses = async (): Promise<never> => {
    throw new AppError({
      kind: "internal",
      code: "query_not_run_here",
      message: "A query is run by run(), atomic() or transaction(), and never by execute().",
    });
  };
  const nothing = async (): Promise<void> => {};
  return {
    init: nothing,
    acquireConnection: refuses,
    beginTransaction: refuses,
    commitTransaction: refuses,
    rollbackTransaction: refuses,
    releaseConnection: nothing,
    destroy: nothing,
  };
}

/**
 * A Kysely that only ever compiles.
 *
 * `run`, `atomic` and `transaction` take the compiled SQL and send it themselves, because
 * the limits of time, the customer and the undoing are ours to set. The dialect here is
 * only what teaches Kysely to write Postgres.
 */
function compilerOf<Tables>(): Kysely<Tables> {
  return new Kysely<Tables>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: refusesToRun,
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createIntrospector: (db: Kysely<unknown>) => new PostgresIntrospector(db),
    },
  });
}

/** How a transaction ended, for whoever reads the error. */
interface Clock {
  readonly startedAt: number;
  readonly timeoutMs: number;
}

function leftOn(clock: Clock, now: () => number): number {
  return clock.timeoutMs - (now() - clock.startedAt);
}

/** What one connection is doing, so that a failure can be read without guessing. */
interface Doing {
  when: When;
  connectionLost: boolean;
}

/**
 * Runs the work of one transaction on one connection, and answers what the project sees.
 *
 * The connection is taken **after** the clock started, so the wait for one counts against
 * the limit. That is the point of counting from `begin`: a pool with everything in use is
 * exactly when a transaction is slowest, and a limit that started counting after the wait
 * would never notice.
 */
async function inOneTransaction<T>(
  pool: Pool,
  options: StoreOptions,
  work: (send: Send, doom: (error: unknown) => void) => Promise<T>,
  now: () => number = Date.now,
): Promise<T> {
  const clock: Clock = { startedAt: now(), timeoutMs: options.timeoutMs };
  const doing: Doing = { when: "before_commit", connectionLost: false };

  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch (error) {
    throw failureOf(error, {
      when: "before_commit",
      overdue: leftOn(clock, now) <= 0,
      connectionLost: true,
    });
  }

  // The listener is why a lost connection can be told from a statement the database
  // refused: a socket cut carries no SQLSTATE, and without this the process dies as well.
  const sawError = (): void => void (doing.connectionLost = true);
  client.on("error", sawError);

  let broken = false;
  try {
    await client.query("begin");
    const left = leftOn(clock, now);
    if (left <= 0) throw overdue();
    // `transaction_timeout` sits a second above our own on purpose: when the two are equal
    // Postgres closes the connection instead of stopping the query, and a closed connection
    // says less than a stopped query does.
    await client.query(
      `set local statement_timeout = ${left}; ` +
        `set local idle_in_transaction_session_timeout = ${left}; ` +
        `set local transaction_timeout = ${options.timeoutMs + 1000}`,
    );

    // What went wrong first, whether or not the project caught it. A transaction that
    // failed is undone whole: a project that catches a failed step and carries on would
    // otherwise commit the half of the work that happened to go through.
    let doomed: { error: unknown } | undefined;
    const doom = (error: unknown): void => void (doomed ??= { error });

    const answer = await work(async (query) => {
      if (doomed !== undefined) throw doomed.error;
      if (leftOn(clock, now) <= 0) throw overdue();
      let result;
      try {
        result = await client.query(query.sql, [...query.parameters]);
      } catch (error) {
        doom(error);
        throw error;
      }
      return { rows: result.rows as readonly unknown[], changed: changedBy(result) };
    }, doom);

    // A step that failed and was caught by the project still undoes the whole thing: the
    // half that went through is not a transaction, it is half of one.
    if (doomed !== undefined) throw doomed.error;
    if (leftOn(clock, now) <= 0) throw overdue();
    doing.when = "commit_sent";
    await client.query("commit");
    doing.when = "before_commit";
    return answer;
  } catch (error) {
    // A connection the database already took away has nothing left to undo, and asking it
    // to would only wait. One that is still there is undone, and if that fails it is gone
    // too, whatever it said a moment ago.
    broken = doing.connectionLost || !(await undone(client));
    throw asFailure(error, {
      when: doing.when,
      overdue: leftOn(clock, now) <= 0,
      connectionLost: doing.connectionLost,
    });
  } finally {
    client.off("error", sawError);
    // A connection the database closed under us never goes back to the pool.
    client.release(broken);
  }
}

/** Our own refusals travel as they are; everything else is read as an error of the database. */
function asFailure(error: unknown, around: Parameters<typeof failureOf>[1]): AppError {
  return error instanceof AppError ? error : failureOf(error, around);
}

function overdue(): AppError {
  return new AppError({
    kind: "dependency_failed",
    code: "database_timeout",
    message: "The transaction passed its limit of time and was undone",
  });
}

/** The one statement of the check, written here and compiled by nobody. */
const ALIVE = { sql: "select 1", parameters: [] } as unknown as CompiledQuery<unknown>;

/**
 * Undoes what is open, and answers whether the connection is worth keeping.
 *
 * It is apart from the running so that the failing side can be tried on its own: a
 * rollback fails when the connection is already gone, and the `error` of that connection
 * usually arrives first, so the race that gets here is not one a test can ask for.
 */
export async function undone(client: { query(sql: string): Promise<unknown> }): Promise<boolean> {
  try {
    await client.query("rollback");
    return true;
  } catch {
    return false;
  }
}

/**
 * How many rows a statement changed.
 *
 * `rowCount` is what the database counted, and it is what a guard compares against. The
 * driver types it as possibly absent, and when it is the rows that came back are all there
 * is to count. It is apart from the sending so that the reading can be tried on its own:
 * a result with no count is rare, and waiting for a real one to show up is waiting for the
 * day it matters.
 */
export function changedBy(result: { rowCount: number | null; rows: readonly unknown[] }): number {
  return result.rowCount ?? result.rows.length;
}

/** What one statement answered. */
export interface Answered {
  rows: readonly unknown[];
  changed: number;
}

/** How a statement is sent, whatever transaction it is part of. */
export type Send = (query: CompiledQuery<unknown>) => Promise<Answered>;

/**
 * The client over one way of sending a statement.
 *
 * `run` and `atomic` of a store each open a transaction of their own; the ones given to
 * `transaction()` send on the connection that transaction already holds. The code is the
 * same either way, which is what makes an `atomic()` inside a `transaction()` part of it.
 */
function databaseOn<Tables>(
  compiler: Kysely<Tables>,
  client: object,
  send: Send,
  doom: (error: unknown) => void,
): Database<Tables> {
  return {
    query: compiler,
    async run<Q extends Compilable<unknown>>(query: Q): Promise<InferResult<Q>> {
      const answered = await send(query.compile());
      return answered.rows as InferResult<Q>;
    },
    async atomic(steps: readonly (Compilable<unknown> | Statement)[]): Promise<void> {
      for (const step of steps) {
        if (isCompilable(step)) {
          await send(step.compile());
          continue;
        }
        const guarded = stepOf(client, step);
        const answered = await send(guarded.write.compile());
        if (answered.changed !== guarded.rows) {
          const refusal = new AppError({
            kind: "conflict",
            code: guarded.code,
            message: "The statement did not change the rows it had to change.",
          });
          doom(refusal);
          throw refusal;
        }
      }
    },
    expectRows(query: Compilable<unknown>, rows: number, code?: string): Statement {
      // Written here, in the `??`, and not behind a constant of another file:
      // `scripts/contract-values.mjs` reads a code where a text is written down, and a
      // code it passes over is a value of the contract with no guard at all.
      return heldStep(client, { write: query, rows, code: code ?? "rows_unexpected" });
    },
  };
}

/** A query of Kysely, told from a step by what it can do and not by a mark of ours. */
function isCompilable(step: Compilable<unknown> | Statement): step is Compilable<unknown> {
  return typeof (step as { compile?: unknown }).compile === "function";
}

/**
 * The store of a database, as middag-io/middag-js-framework#13 leaves it.
 *
 * It is not exported yet: middag-io/middag-js-framework#18 gives it its final signature,
 * with the three users, and middag-io/middag-js-framework#15 the filter by customer. Until
 * then only the tests of this package use it.
 */
export async function openPostgres<Tables>(
  options: StoreOptions & { address: string },
): Promise<{ database: PostgresDatabase<Tables>; health: readonly HealthCheck[] }> {
  const pool = poolFor(options.address);
  const compiler = compilerOf<Tables>();
  // Identity, and nothing else: it is what tells a step of this store from a step of
  // another one, and nothing is ever read off it.
  const mine = {};

  const database: PostgresDatabase<Tables> = {
    query: compiler,
    async run<Q extends Compilable<unknown>>(query: Q): Promise<InferResult<Q>> {
      return inOneTransaction(pool, options, async (send) => {
        const answered = await send(query.compile());
        return answered.rows as InferResult<Q>;
      });
    },
    expectRows(query: Compilable<unknown>, rows: number, code?: string): Statement {
      return heldStep(mine, { write: query, rows, code: code ?? "rows_unexpected" });
    },
    async atomic(steps: readonly (Compilable<unknown> | Statement)[]): Promise<void> {
      await inOneTransaction(pool, options, async (send, doom) => {
        await databaseOn<Tables>(compiler, mine, send, doom).atomic(steps);
      });
    },
    async transaction<T>(work: (tx: Database<Tables>) => Promise<T>): Promise<T> {
      return inOneTransaction(pool, options, async (send, doom) => {
        let open = true;
        const inside = databaseOn<Tables>(
          compiler,
          mine,
          async (query) => {
            // A `tx` kept past its `transaction()` would send on a connection that is back in
            // the pool, and so into somebody else's transaction.
            if (!open) {
              throw new AppError({
                kind: "internal",
                code: "transaction_ended",
                message: "This transaction has ended, and nothing more can be sent on it.",
              });
            }
            return send(query);
          },
          doom,
        );
        try {
          return await work(inside);
        } finally {
          open = false;
        }
      });
    },
  };

  const health: readonly HealthCheck[] = [
    {
      name: "database",
      async run(): Promise<HealthStatus> {
        try {
          await inOneTransaction(pool, options, async (send) => send(ALIVE));
          return "passed";
        } catch {
          return "failed";
        }
      },
    },
  ];

  return { database, health };
}
