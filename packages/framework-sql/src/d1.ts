/**
 * The same client on D1, and what D1 cannot do in its type.
 *
 * D1 has no open transaction: what is all or nothing goes in one `batch()`, so `atomic()`
 * is a `batch()` and `transaction()` is not in the type at all. It also does not stop a
 * query when the limit of time arrives: what ends there is the waiting, and the query goes
 * on, which is why a write that passed the limit ends as an outcome nobody knows.
 */
import { AppError, isAppError } from "@middag-io/framework";
import type { HealthCheck } from "@middag-io/framework";
import {
  Kysely,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
  type Compilable,
  type CompiledQuery,
  type Driver,
  type InferResult,
} from "kysely";
import type { Database, Statement, Store, StoreOptions } from "./client.js";
import { customersOf } from "./customers.js";
import { heldStep, stepOf } from "./statements.js";

/**
 * What this client uses of the D1 binding, named by its shape and by no import: D1 is given
 * by the runtime, and `packages/framework-sql/src` may name only `@middag-io/framework`,
 * `kysely` and `pg`. A `D1Database` of the Workers types fits this by shape, and
 * `test/types/d1.ts` is where that is proved.
 */
export interface D1Binding {
  prepare(query: string): D1Prepared;
  batch(statements: D1Prepared[]): Promise<D1Answer[]>;
}

/** One statement, ready to run or to go into a `batch()`. */
export interface D1Prepared {
  bind(...values: unknown[]): D1Prepared;
  all(): Promise<D1Answer>;
}

/**
 * What D1 answers. Only the rows are read: how many rows a write changed is asked of
 * `changes()` inside the batch itself, by the guard of `expectRows()`, where the answer
 * still belongs to the statement before it.
 */
export interface D1Answer {
  readonly results: readonly unknown[];
}

/** What `openD1` needs: the options every store has, and the binding itself. */
export interface D1Options extends StoreOptions {
  database: D1Binding;
}

/**
 * The guard of `expectRows()`, which is the second of the two statements it becomes.
 *
 * When the count matches, the `case` answers 1 and the rest is never evaluated. When it
 * does not, `json_extract` is asked for a path that begins with `!`, which no path ever
 * does, so it fails and D1 undoes the whole `batch()`. The `'!' ||` is in the SQL and not
 * in the parameter on purpose: no value of `code` can turn the guard off, which is what
 * `json(?)` allowed — `null`, `123`, `true` and `[]` are JSON, and with them the write
 * stayed. SQLite then names the path in its message, and that is how the error carries the
 * code of the step that failed.
 */
const GUARD = "select case when changes() = ? then 1 else json_extract('{}', '!' || ?) end";

/** The code of the step, read back from the message of SQLite and from nowhere else. */
const GUARD_FAILED = /bad JSON path: '!([a-z][a-z0-9_]*)'/;

/** The code of a step whose own code was not given, or was not one of this `atomic()`. */
const UNEXPECTED = "rows_unexpected";

/** No step of `atomic()` wrote a code: nothing is read back from a message. */
const NO_CODES: ReadonlySet<string> = new Set<string>();

/**
 * The client of one D1 database.
 *
 * `timeoutMs` is how long anybody waits, and never how long the database works: D1 takes no
 * limit of its own, so what passes it is given up on, not stopped.
 */
export function openD1<Tables>(options: D1Options): Store<Tables> {
  const binding = options.database;
  const timeoutMs = options.timeoutMs;
  // The identity of this client, which is what tells its steps from another's.
  const client: object = {};

  const kysely = compilerOf<Tables>();

  const database: Database<Tables> = {
    query: kysely,

    async run<Q extends Compilable<unknown>>(query: Q): Promise<InferResult<Q>> {
      const compiled = query.compile();
      const answer = await answered(
        () => bound(binding, compiled).all(),
        changes(compiled),
        timeoutMs,
        NO_CODES,
      );
      return answer.results as unknown as InferResult<Q>;
    },

    async atomic(steps: readonly (Compilable<unknown> | Statement)[]): Promise<void> {
      const batch: D1Prepared[] = [];
      const codes = new Set<string>();
      for (const step of steps) {
        if (isCompilable(step)) {
          batch.push(bound(binding, step.compile()));
          continue;
        }
        const held = stepOf(client, step);
        batch.push(bound(binding, held.write.compile()));
        batch.push(binding.prepare(GUARD).bind(held.rows, held.code));
        codes.add(held.code);
      }
      // A list with nothing in it changes nothing, and asking D1 to say so costs a journey.
      if (batch.length === 0) return;
      await answered(() => binding.batch(batch), true, timeoutMs, codes);
    },

    expectRows(query: Compilable<unknown>, rows: number, code: string = UNEXPECTED) {
      return heldStep(client, { write: query, rows, code });
    },
  };

  const health: HealthCheck = {
    name: "database",
    async run(): Promise<"passed"> {
      await answered(() => binding.prepare("select 1").all(), false, timeoutMs, NO_CODES);
      return "passed";
    },
  };

  return {
    // D1 has no row-level security: what the filter misses, nothing underneath catches.
    barrier: "filter_only",
    customers: customersOf<Tables, Database<Tables>>(() => database, kysely, {
      withoutCustomer: options.withoutCustomer,
      everyNameKnown: true,
      // On D1 there is one binding and no users, so a query across every customer goes the
      // same way as any other: what it does not carry is the filter. The credential that
      // `middag-io/middag-js-framework#18` asks for is of Postgres, where `across` is a
      // user of its own; refusing here would refuse a thing that works.
      acrossWith: () => database,
    }),
    health: [health],
  };
}

/** The statement of a compiled query, with its parameters where the database wants them. */
function bound(binding: D1Binding, compiled: CompiledQuery): D1Prepared {
  return binding.prepare(compiled.sql).bind(...compiled.parameters);
}

/**
 * Whether the query may change a row. A `select` is the only thing that surely does not:
 * anything else, a raw statement included, is treated as a write, so that a limit of time
 * that passes is never read as "nothing happened" when nobody can tell.
 */
function changes(compiled: CompiledQuery): boolean {
  return compiled.query.kind !== "SelectQueryNode";
}

/** A query builder of Kysely, told apart from a step of `atomic()` by what it can do. */
function isCompilable(value: Compilable<unknown> | Statement): value is Compilable<unknown> {
  return typeof (value as Compilable<unknown>).compile === "function";
}

/**
 * The work, with the limit of time around it and the errors of the database turned into
 * errors of the application. When the limit arrives the waiting ends and the query goes on,
 * so what the database answers afterwards is read by nobody.
 */
async function answered<T>(
  work: () => Promise<T>,
  write: boolean,
  timeoutMs: number,
  codes: ReadonlySet<string>,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(lateness(write)), timeoutMs);
  });

  try {
    // The work starts inside the `try`, so a binding that throws where it would have
    // answered is read here like any other failure. And `Promise.race` keeps listening to
    // it after the limit has gone, which is what makes the answer nobody waits for an
    // answer somebody still handles, and never a rejection that ends a service.
    return await Promise.race([work(), late]);
  } catch (error) {
    throw isAppError(error) ? error : failure(error, write, codes);
  } finally {
    clearTimeout(timer);
  }
}

/** The limit of time, which says nothing about a write: the query is still running. */
function lateness(write: boolean): AppError {
  return write
    ? new AppError({
        kind: "outcome_unknown",
        code: "write_outcome_unknown",
        message: "The database took longer than the limit, and the write may have happened.",
      })
    : new AppError({
        kind: "dependency_failed",
        code: "database_timeout",
        message: "The database took longer than the limit.",
      });
}

/**
 * What the database said, as an error of the application. The message of the database goes
 * to `cause` and never to the message: the only thing read out of it is a code this client
 * wrote into the statement itself, and only when it is one of the codes of this `atomic()`.
 */
function failure(error: unknown, write: boolean, codes: ReadonlySet<string>): AppError {
  const said = saying(error);

  const guard = GUARD_FAILED.exec(said);
  if (guard !== null) {
    // Only a code this client wrote into this very `batch()` is read back. Anything else
    // the database may have said that looks like one is not a code of ours.
    const said_code = guard[1];
    const code = said_code !== undefined && codes.has(said_code) ? said_code : UNEXPECTED;
    return refusal(
      code,
      "conflict",
      "The write changed another number of rows than the one expected.",
      error,
    );
  }

  if (said.includes("UNIQUE constraint failed")) {
    return refusal("row_exists", "conflict", "A row with these values is already there.", error);
  }
  if (said.includes("FOREIGN KEY constraint failed")) {
    return refusal(
      "row_reference",
      "conflict",
      "The row points at a row that is not there.",
      error,
    );
  }
  if (said.includes("NOT NULL constraint failed") || said.includes("CHECK constraint failed")) {
    return refusal("row_invalid", "invalid", "The row is not one the table accepts.", error);
  }
  if (said.includes("SQLITE_BUSY")) {
    return refusal(
      "write_conflict",
      "conflict",
      "Another write of the database was in the way.",
      error,
    );
  }
  // A code of SQLite is the database answering, so what it refused it also undid.
  if (said.includes("SQLITE_")) {
    return refusal("database_failed", "internal", "The database refused the query.", error);
  }
  // Nothing of the database in it: the journey itself failed, and a write that was sent and
  // lost its answer is a write nobody can say happened or not.
  return write
    ? refusal(
        "write_outcome_unknown",
        "outcome_unknown",
        "The answer of the database was lost, and the write may have happened.",
        error,
      )
    : refusal("database_unavailable", "dependency_failed", "The database did not answer.", error);
}

/**
 * One error of the application, with the one of the database kept in `cause`. The code
 * comes first because `scripts/contract-values.mjs` reads the first argument of a call
 * whose first parameter is a `code`: a code written anywhere else is a code with no guard.
 */
function refusal(
  code: string,
  kind: "conflict" | "invalid" | "dependency_failed" | "outcome_unknown" | "internal",
  message: string,
  cause: unknown,
): AppError {
  return new AppError({ kind, code, message, cause });
}

/** What an error says, its own `cause` included, and an empty text when it says nothing. */
function saying(error: unknown): string {
  if (!(error instanceof Error)) return "";
  const cause = error.cause;
  return cause instanceof Error ? `${error.message}\n${cause.message}` : error.message;
}

/**
 * A Kysely that only ever compiles.
 *
 * Every builder Kysely hands back carries an `execute()` of its own. Wired to a driver
 * that runs, `database.query.selectFrom("orders").execute()` runs — and runs **outside**
 * `run()` and `atomic()`, which is outside the undoing of a batch and, from
 * `middag-io/middag-js-framework#15`, outside the filter by customer. On D1 that filter is
 * the only barrier there is: no policy of the database stands behind it. One door that
 * works and one that quietly does less is worse than no door, because the one that does
 * less is the shorter thing to write.
 *
 * So the dialect here is what teaches Kysely to write SQLite, and nothing that runs it.
 * `run()` and `atomic()` take the compiled SQL and send it themselves.
 */
function compilerOf<Tables>(): Kysely<Tables> {
  return new Kysely<Tables>({
    dialect: {
      createAdapter: () => new SqliteAdapter(),
      createDriver: refusesToRun,
      createIntrospector: (database: Kysely<unknown>) => new SqliteIntrospector(database),
      createQueryCompiler: () => new SqliteQueryCompiler(),
    },
  });
}

/** The driver of that dialect, which answers the same thing to everything that runs. */
function refusesToRun(): Driver {
  const refuses = async (): Promise<never> => {
    throw new AppError({
      kind: "internal",
      code: "query_not_run_here",
      // D1 has no open transaction, so what is named here is what there is to write.
      message: "A query is run by run() or atomic(), and never by execute().",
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
