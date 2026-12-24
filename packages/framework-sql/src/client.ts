// The database client: one shape over Postgres and over D1, with the difference between
// them in the type and never hidden. `middag-io/middag-js-framework#13` makes the Postgres
// side of it, and `middag-io/middag-js-framework#14` the D1 one.
import type { Context, HealthCheck } from "@middag-io/framework";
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

/**
 * The databases of a store: one customer's, or every customer's.
 *
 * A project never holds a database that belongs to nobody. It asks for the one of the
 * customer in hand, and the filter is in every query of it; or it says, in words that go
 * to the log, that this piece of work is of every customer at once.
 */
export interface Customers<Tables, Db extends Database<Tables> = Database<Tables>> {
  /** The database of the customer of this context. `customer_required` when it has none, or a blank one. */
  for(context: Context): Db;
  /**
   * Every customer, for a job or a list of the operator. The reason is written in the log
   * with the request and the actor, and an empty one is refused.
   */
  across(context: Context, reason: string): Db;
}

/**
 * What stops a query that forgot the customer.
 *
 * `filter_only` is the filter of this package and nothing underneath it, which is what D1
 * has. `middag-io/middag-js-framework#17` adds the value for a Postgres whose policies
 * refuse the row as well, so a `switch` over this needs a default case.
 */
/**
 * What keeps the customers apart in one database.
 *
 * `users_apart` is the shape `middag-io/middag-js-framework#18` asks for: the service
 * connects as a user that owns nothing, and the tables of the framework are read by a
 * second user that the routes never hold. `same_user` is for a provider that will not let
 * a project make users — every table is forced, and the `README.md` says what that does
 * not stop. `filter_only` is D1, which has no policies at all, and there the filter is the
 * whole protection.
 */
export type Barrier = "users_apart" | "same_user" | "filter_only";

/** A database as a project holds it: never one database, but the way to ask for one. */
export interface Store<Tables, Db extends Database<Tables> = Database<Tables>> {
  readonly barrier: Barrier;
  readonly customers: Customers<Tables, Db>;
  readonly health: readonly HealthCheck[];
}

/** What a store needs before it knows which database it is. */
export interface StoreOptions {
  /**
   * Tables of the project that belong to no customer. Checked when the policies exist, in
   * `middag-io/middag-js-framework#17`.
   */
  withoutCustomer?: readonly string[];
  /**
   * Functions `security definer` the project has read and accepts, with their schema. One
   * of them runs as its owner and reads past every policy, so the start refuses any it was
   * not told about. Named here rather than allowed by a rule, because reading one is the
   * whole of the decision.
   */
  definerFunctions?: readonly string[];
  timeoutMs: number;
}
