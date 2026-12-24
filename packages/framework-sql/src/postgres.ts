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
import { refuseTheStart, whatStopsTheStart, whatTheStartReads } from "./start.js";
import type { Ask, StartFinding } from "./start.js";
import { Pool } from "pg";
import type { PoolClient } from "pg";
import type { Context } from "@middag-io/framework";
import { AppError } from "@middag-io/framework";
import type { HealthCheck, HealthStatus, Logger, Secret } from "@middag-io/framework";
import type { Database, PostgresDatabase, Statement, Store, StoreOptions } from "./client.js";
import { customersOf } from "./customers.js";
import { ofContext, onePerCall } from "./lending.js";
import type { Closes, Ended, Lends, Lent, Talks } from "./lending.js";
import { failureOf } from "./failures.js";
import type { When } from "./failures.js";
import { heldStep, stepOf } from "./statements.js";
import { inWorker, openThroughHyperdrive, refuseLongLimit } from "./worker.js";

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
/**
 * **Three of these refusals are never reached, and they stay.** Kysely asks for a
 * connection before it begins a transaction, and the connection already refuses, so
 * `beginTransaction`, `commitTransaction` and `rollbackTransaction` are unreachable
 * through anything a project can write. No test gets to them and the `Driver` interface
 * does not allow leaving them out.
 *
 * They are written down here rather than given a test that pretends to cover them, and
 * they refuse rather than do nothing, because what makes them unreachable is the **order**
 * Kysely happens to use today. The day that order changes, a method that did nothing would
 * open the door this whole function exists to shut. The session on
 * middag-io/middag-js-framework#14 found the same three on the D1 side and named them the
 * same way.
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
export async function inOneTransaction<T>(
  lends: Lends,
  options: StoreOptions,
  work: (send: Send, doom: (error: unknown) => void) => Promise<T>,
  now: () => number = Date.now,
  /**
   * The customer this transaction belongs to, which the policies of the database compare
   * each row against. Empty is a transaction of no customer, and under the policies of
   * `middag-io/middag-js-framework#17` it reads **nothing**: that is the answer a query
   * that forgot the customer is meant to get.
   */
  customerRef: string = "",
): Promise<T> {
  const clock: Clock = { startedAt: now(), timeoutMs: options.timeoutMs };
  const doing: Doing = { when: "before_commit", connectionLost: false };

  let lent: Lent;
  try {
    lent = await lends();
  } catch (error) {
    // Waiting for a connection counts against the limit, and so does failing to get
    // one. A refusal of ours — a context that ended, a transaction of the same context
    // that was undone — says what it is and is not read as the database going away.
    throw asFailure(error, {
      when: "before_commit",
      overdue: leftOn(clock, now) <= 0,
      connectionLost: true,
    });
  }
  const client: Talks = lent.client;

  // The listener is why a lost connection can be told from a statement the database
  // refused: a socket cut carries no SQLSTATE, and without this the process dies as well.
  const sawError = (): void => void (doing.connectionLost = true);
  client.on("error", sawError);

  let broken = false;
  let byLimit = false;
  try {
    await client.query("begin");
    const left = leftOn(clock, now);
    if (left <= 0) throw overdue();
    // `transaction_timeout` sits a second above our own on purpose: when the two are equal
    // Postgres closes the connection instead of stopping the query, and a closed connection
    // says less than a stopped query does.
    // One trip, and **one statement**: the limits and the customer together.
    //
    // `set_config(..., true)` is `set local` written as a function, so it ends with the
    // transaction — which is what keeps a connection from carrying one customer back to
    // the pool and handing it to the next. It is written this way rather than as four
    // `set local` because a statement that carries a parameter cannot be one of several
    // in a trip, and the customer **has** to be a parameter: it is a value that arrived
    // from outside, and the only place it may be read is as data.
    await client.query(
      `select set_config('statement_timeout', $1, true),
              set_config('idle_in_transaction_session_timeout', $1, true),
              set_config('transaction_timeout', $2, true),
              set_config('framework.customer_ref', $3, true)`,
      [String(left), String(options.timeoutMs + 1000), customerRef],
    );

    // What went wrong first, whether or not the project caught it. A transaction that
    // failed is undone whole: a project that catches a failed step and carries on would
    // otherwise commit the half of the work that happened to go through.
    let doomed: { error: unknown } | undefined;
    const doom = (error: unknown): void => void (doomed ??= { error });

    // The limit is kept by a clock of its own as well as at each step. Work that is
    // waiting on something other than a statement — in a Worker, a query of the same
    // context waiting for this very connection — would otherwise never reach a step
    // where the clock is read, and the transaction would hold the connection for as
    // long as the waiting lasted, which is forever.
    const limit = deadline(leftOn(clock, now));
    const running = work(async (query) => {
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
    // What loses the race still ends, and a rejection nobody is listening to any more
    // is not a failure of its own.
    running.catch(() => undefined);
    let answer: T;
    try {
      answer = await Promise.race([running, limit.hit]);
    } finally {
      limit.clear();
    }

    // A step that failed and was caught by the project still undoes the whole thing: the
    // half that went through is not a transaction, it is half of one.
    if (doomed !== undefined) throw doomed.error;
    // The clock of its own above loses this race on purpose: it is read once more here,
    // because work that finished a moment before the limit leaves the deadline settled
    // and ignored. Without this line a `COMMIT` would go out after the time was up, and a
    // commit sent is the one thing that cannot be taken back.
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
    const failure = asFailure(error, {
      when: doing.when,
      overdue: leftOn(clock, now) <= 0,
      connectionLost: doing.connectionLost,
    });
    // What the lender needs to know: a transaction undone by its limit must not hand
    // the connection to a query of the same context that was already waiting for it.
    byLimit = failure.code === "database_timeout";
    throw failure;
  } finally {
    client.off("error", sawError);
    // A connection the database closed under us never goes back to the pool, and in a
    // Worker never goes back to the context either.
    lent.giveBack({ broken, byLimit });
  }
}

/** The `Pool` of Node.js, as a lender: two queries at the same time get two connections. */
export function fromPool(pool: Pool): Lends {
  return async (): Promise<Lent> => {
    const client: PoolClient = await pool.connect();
    return {
      client: client as unknown as Talks,
      giveBack: (ended: Ended) => client.release(ended.broken),
    };
  };
}

/** Our own refusals travel as they are; everything else is read as an error of the database. */
function asFailure(error: unknown, around: Parameters<typeof failureOf>[1]): AppError {
  return error instanceof AppError ? error : failureOf(error, around);
}

/**
 * A clock that rejects when the time is up, cleared when it is no longer needed.
 *
 * It is what makes the limit a limit of the whole transaction even when the work is
 * waiting on something that is not a statement.
 */
function deadline(msLeft: number): { hit: Promise<never>; clear: () => void } {
  // Set by the line below, which runs before the promise is handed back: what makes
  // this definite is that the body of a promise runs there and then.
  let timer!: ReturnType<typeof setTimeout>;
  const hit = new Promise<never>((_, no) => {
    timer = setTimeout(() => no(overdue()), Math.max(0, msLeft));
  });
  return { hit, clear: () => clearTimeout(timer) };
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

/** What `openPostgres` answers, until middag-io/middag-js-framework#18 gives it its shape. */
export interface PostgresStore<Tables> extends Store<Tables, PostgresDatabase<Tables>> {
  /**
   * For a call that has no context, which is the tables of the framework: `may()` of
   * middag-io/middag-js-framework#19, and the check at the start.
   *
   * **It lends the credential `framework` and not `app`**, because that is the whole
   * reason the second user exists: `framework_customer_access` has to be read before
   * anybody knows which customer this request is of, and a user held to a customer cannot
   * answer which customers there are. Lent as `app`, which is how this was written first,
   * `may()` asked the access table with no customer set, the policy compared `customer_ref`
   * against the empty string, and the answer was that this person may use nothing — a
   * refusal that reads exactly like a right one.
   *
   * A table of the project is refused here, and that is `users_apart` working: a query of
   * a customer's rows goes through `customers.for(context)`.
   *
   * In a Worker it opens a connection of its own and closes it before it answers, because
   * there is no context to hang one on and nothing else would ever close it.
   */
  readonly database: PostgresDatabase<Tables>;
  /**
   * For a call of a request. In a Worker every query of one context goes on one
   * connection, opened at the first of them and closed when the context ends, so two at
   * the same time wait for each other. From Node.js the pool answers as it always did.
   */
  inContext(context: Context): PostgresDatabase<Tables>;
  readonly health: readonly HealthCheck[];
}

/** How a store is opened, with one address for each user that has one. */
export interface PostgresOptions extends StoreOptions {
  /** The user of the routes. It owns nothing and never leaves its customer. */
  app: Secret;
  /**
   * The user of the tables of the framework, which are read before anybody knows the
   * customer. `same_user` is for a provider that will not let a project make users: then
   * everything is one user, every table is forced, and `across()` does not exist.
   */
  framework: Secret | "same_user";
  /** Only for a service that uses `customers.across()`. */
  across?: Secret;
  /** Where the warning of `same_user` goes. A store with none says nothing. */
  log?: Logger;
  /** Which runtime to behave as. Only a test says it; everything else is measured. */
  runtime?: "worker" | "node";
}

/**
 * The store of a database, with the users of middag-io/middag-js-framework#18.
 *
 * **Three addresses and not one.** The user of the routes is held to its customer by the
 * policies of middag-io/middag-js-framework#17, which is what makes the second barrier a
 * barrier; the tables of the framework have to be read before anybody knows which customer
 * this is, so they are read by a user of their own; and a query that really does go over
 * every customer says so by holding a third credential that the routes never see. One
 * address for all three would make each of those a matter of remembering.
 */
export async function openPostgres<Tables>(
  options: PostgresOptions,
): Promise<PostgresStore<Tables>> {
  const worker = options.runtime === undefined ? inWorker() : options.runtime === "worker";
  // Before anything is opened: a limit that cannot hold is not a limit, and finding that
  // out on the first slow query would be finding it out in front of a customer.
  if (worker) refuseLongLimit(options.timeoutMs);

  const sameUser = options.framework === "same_user";
  // Said once, at the start, and not where it would be read as the answer to one request.
  // What this mode does not stop is in the `README.md`: plain SQL of an attacker inside
  // the service can set either mark, or another customer. It is weaker than being apart,
  // and a service that runs this way should be able to find that out from its own log.
  if (sameUser) {
    options.log?.log("warn", "database_same_user", {
      says: "one user for the service, the migrations and the tables of the framework",
    });
  }
  const appAddress = options.app.reveal();
  const acrossAddress = options.across?.reveal();

  const compiler = compilerOf<Tables>();
  // Identity, and nothing else: it is what tells a step of this store from a step of
  // another one, and nothing is ever read off it. One for the store, so that a step made
  // here is accepted by the database of any context of it.
  const mine = {};

  /** One way of getting a connection, for one address. */
  const lending = (address: string): { alone: Lends; forContext: (c: Context) => Lends } => {
    const open = async (): Promise<Closes> => openThroughHyperdrive(address);
    const alone: Lends = worker ? onePerCall(open) : fromPool(poolFor(address));
    return {
      alone,
      forContext: (context: Context) => (worker ? ofContext(context, address, open) : alone),
    };
  };

  const asApp = lending(appAddress);
  const frameworkAddress = sameUser ? undefined : (options.framework as Secret).reveal();
  const asFramework = frameworkAddress === undefined ? undefined : lending(frameworkAddress);
  const asAcross = acrossAddress === undefined ? undefined : lending(acrossAddress);
  // The credential the store lends where there is no context: `framework`, and `app` only
  // where there is no second user to lend. See `PostgresStore.database`.
  const alone = (asFramework ?? asApp).alone;

  /**
   * Everything the start asks of the database, asked **once**, before anything is served.
   *
   * It was written, tested and covered whole before anything called it, and a store opened
   * fine over a database with no policies at all — the promise of
   * `middag-io/middag-js-framework#17` that a table with no second barrier stops the
   * service was not true of a service. A guard that nothing calls is the shape every other
   * defect of this release has taken, and it is the one that cost the most to find,
   * because every test of it passed.
   *
   * Each user is asked about itself, over its own connection: what a role may do is a
   * question only that role can answer about itself without guessing. The catalogue is
   * read as the user of the service, because what matters is what **it** can reach.
   *
   * All of it on **one** connection for each user, and not one for each question.
   *
   * On a Worker a call with no context opens a connection of its own and closes it before
   * it answers, which is right for a call and wrong six times over for a start: measured
   * through the proxy, reading the catalogue a question at a time opened six connections
   * before the first request was served, and Hyperdrive gives a Worker a budget of them.
   * One transaction, every question inside it, and the answers are of one moment besides.
   */
  const readingWith = async <T>(lends: Lends, work: (ask: Ask) => Promise<T>): Promise<T> =>
    inOneTransaction(lends, options, async (send) =>
      work(
        async <Row>(sql: string): Promise<readonly Row[]> =>
          (await send({ sql, parameters: [] } as unknown as CompiledQuery<unknown>))
            .rows as readonly Row[],
      ),
    );

  const read = await readingWith(asApp.alone, async (ofTheApp) =>
    asFramework === undefined
      ? whatTheStartReads([ofTheApp], ofTheApp)
      : readingWith(asFramework.alone, async (ofTheFramework) =>
          whatTheStartReads([ofTheApp, ofTheFramework], ofTheApp, ofTheFramework),
        ),
  );
  const stops = whatStopsTheStart(read, sameUser ? "same_user" : "users_apart", {
    withoutCustomer: options.withoutCustomer ?? [],
    definerFunctions: options.definerFunctions ?? [],
  });
  if (stops.length > 0) throw refuseTheStart(stops as [StartFinding, ...StartFinding[]]);

  const health: readonly HealthCheck[] = [
    {
      name: "database",
      async run(): Promise<HealthStatus> {
        try {
          await inOneTransaction(alone, options, async (send) => send(ALIVE));
          return "passed";
        } catch {
          return "failed";
        }
      },
    },
  ];

  const inContext = (context: Context): PostgresDatabase<Tables> =>
    // The customer of the context, or empty when it carries none. Empty is not a hole:
    // under the policies it reads nothing, which is the answer a query of no customer is
    // meant to get. `customerOf` refuses instead, and refusing is for the filter to do
    // where a customer is required, not for every transaction a context ever opens.
    storeOn<Tables>(compiler, mine, asApp.forContext(context), options, context.customerRef ?? "");
  const acrossIn =
    asAcross === undefined
      ? undefined
      : (context: Context): PostgresDatabase<Tables> =>
          storeOn<Tables>(
            compiler,
            mine,
            asAcross.forContext(context),
            options,
            context.customerRef ?? "",
          );

  return {
    barrier: sameUser ? "same_user" : "users_apart",
    // Per context, and not one database kept: on a Worker the connection a query goes on
    // is the one that context is lending, and a database made once would be of the first
    // context that asked.
    customers: customersOf<Tables, PostgresDatabase<Tables>>(inContext, compiler, {
      withoutCustomer: options.withoutCustomer,
      ...(acrossIn === undefined ? {} : { acrossWith: acrossIn }),
    }),
    database: storeOn<Tables>(compiler, mine, alone, options),
    inContext,
    health,
  };
}

/** The store itself, over one way of getting a connection. */
function storeOn<Tables>(
  compiler: Kysely<Tables>,
  mine: object,
  lends: Lends,
  options: StoreOptions,
  customerRef: string = "",
): PostgresDatabase<Tables> {
  return {
    query: compiler,
    async run<Q extends Compilable<unknown>>(query: Q): Promise<InferResult<Q>> {
      return inOneTransaction(
        lends,
        options,
        async (send) => {
          const answered = await send(query.compile());
          return answered.rows as InferResult<Q>;
        },
        Date.now,
        customerRef,
      );
    },
    expectRows(query: Compilable<unknown>, rows: number, code?: string): Statement {
      return heldStep(mine, { write: query, rows, code: code ?? "rows_unexpected" });
    },
    async atomic(steps: readonly (Compilable<unknown> | Statement)[]): Promise<void> {
      await inOneTransaction(
        lends,
        options,
        async (send, doom) => {
          await databaseOn<Tables>(compiler, mine, send, doom).atomic(steps);
        },
        Date.now,
        customerRef,
      );
    },
    async transaction<T>(work: (tx: Database<Tables>) => Promise<T>): Promise<T> {
      return inOneTransaction(
        lends,
        options,
        async (send, doom) => {
          let open = true;
          const inside = databaseOn<Tables>(
            compiler,
            mine,
            async (query) => {
              // A `tx` kept past its `transaction()` would send on a connection that is back
              // in the pool, and so into somebody else's transaction.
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
        },
        Date.now,
        customerRef,
      );
    },
  };
}
