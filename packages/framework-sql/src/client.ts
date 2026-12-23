// The database client: one shape over Postgres and over D1, with the difference between
// them in the type and never hidden. `middag-io/middag-js-framework#13` makes the Postgres
// side of it, and `middag-io/middag-js-framework#14` the D1 one.
import type { Compilable, InferResult, Kysely } from "kysely";

declare const statement: unique symbol;

/**
 * One step of `atomic()` that is not a query of its own: it compares what the step before
 * it changed, and undoes the whole of it when the number is another one. Only the client
 * that made it accepts it back.
 */
export interface Statement {
  readonly [statement]: true;
}

/**
 * The database of one customer, or of all of them. `query` is Kysely's, with the methods
 * that build a query and none of those that run one: what runs a query is `run`, `atomic`
 * and, on Postgres alone, `transaction`.
 */
export interface Database<Tables> {
  readonly query: Pick<
    Kysely<Tables>,
    "selectFrom" | "insertInto" | "updateTable" | "deleteFrom" | "with" | "fn"
  >;
  run<Q extends Compilable<unknown>>(query: Q): Promise<InferResult<Q>>;

  /** All or nothing, on Postgres and on D1, in the order of the list. */
  atomic(steps: readonly (Compilable<unknown> | Statement)[]): Promise<void>;

  /**
   * Inside `atomic()`: undoes everything unless the query changed exactly this many rows.
   * The error is a conflict, with this code or `rows_unexpected`.
   */
  expectRows(query: Compilable<unknown>, rows: number, code?: string): Statement;
}

/**
 * What Postgres adds. D1 has no open transaction, so `transaction()` is not in its type and
 * a project that calls it does not compile.
 */
export interface PostgresDatabase<Tables> extends Database<Tables> {
  transaction<T>(work: (tx: Database<Tables>) => Promise<T>): Promise<T>;
}

/** What a store needs before it knows which database it is. */
export interface StoreOptions {
  /**
   * Tables of the project that belong to no customer. Checked when the policies exist, in
   * `middag-io/middag-js-framework#17`.
   */
  withoutCustomer?: readonly string[];
  timeoutMs: number;
}
