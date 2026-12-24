/**
 * The filter by customer, which enters every query by itself.
 *
 * A project that has to remember a `where` is a project where one query, one day, will not
 * have it — and that query is found by the customer whose rows it showed. So the filter is
 * not something a query carries: it is put into the tree of every query by a plugin of
 * Kysely, before the SQL is written, and a query the plugin cannot read is refused instead
 * of sent.
 *
 * It is one of two locks and not the only one. On Postgres the policies of
 * `middag-io/middag-js-framework#17` refuse the row underneath, so a query that got past
 * here still reads nothing; on D1 there is no such thing, and this is the whole barrier.
 */
import { AppError } from "@middag-io/framework";
import type { Context } from "@middag-io/framework";
import {
  AliasNode,
  BinaryOperationNode,
  ColumnNode,
  DeleteQueryNode,
  IdentifierNode,
  InsertQueryNode,
  JoinNode,
  OnConflictNode,
  OperationNodeTransformer,
  OperatorNode,
  ParensNode,
  PrimitiveValueListNode,
  QueryNode,
  ReferenceNode,
  SelectQueryNode,
  SelectionNode,
  TableNode,
  UpdateQueryNode,
  ValueListNode,
  ValueNode,
} from "kysely";
import type {
  ColumnUpdateNode,
  Compilable,
  CommonTableExpressionNode,
  Kysely,
  WithNode,
  KyselyPlugin,
  OperationNode,
  PluginTransformQueryArgs,
  PluginTransformResultArgs,
  QueryResult,
  RootOperationNode,
  SchemableIdentifierNode,
  UnknownRow,
} from "kysely";
import { KNOWN, REFUSED } from "./nodes.js";
import type { Customers, Database, Statement } from "./client.js";
import { statementUnknown } from "./statements.js";

/** The column, in every table of the project that belongs to a customer. */
export const COLUMN = "customer_ref";

/** What the filter needs to know before it can read a query. */
export interface Filtering {
  /** The customer every table of the query is bound to. */
  readonly customerRef: string;
  /** Tables of the project that belong to no customer, which are left alone. */
  readonly withoutCustomer: ReadonlySet<string>;
  /**
   * Whether every expression of a `with` knows every name of it, which is how SQLite reads
   * one with or without the word `recursive`. Postgres does so only with the word. Said
   * wrongly for Postgres, a table would be taken for an expression, so absent is no.
   */
  readonly everyNameKnown?: boolean;
}

/**
 * The plugin.
 *
 * `transformQuery` runs when the query is compiled, which is before anything is sent, so
 * every refusal here happens before the database hears of it.
 */
export function filterFor(filtering: Filtering): KyselyPlugin {
  return {
    transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
      refuseWhatCannotBeRead(args.node);
      return new ByCustomer(filtering).transformNode(args.node);
    },
    transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
      // The rows come back as they are: this plugin changes what is asked, never what
      // the database answered.
      return Promise.resolve(args.result);
    },
  };
}

/**
 * Walks the tree as it arrived and stops at the first node the filter cannot read.
 *
 * This is apart from the transform on purpose. The transform rebuilds what it knows, and a
 * node it does not know would travel through it untouched; here nothing is rebuilt and
 * nothing is skipped, so a kind that is in neither list of `nodes.ts` stops the query.
 */
function refuseWhatCannotBeRead(node: unknown): void {
  const left: unknown[] = [node];
  while (left.length > 0) {
    const here = left.pop();
    if (Array.isArray(here)) {
      left.push(...here);
      continue;
    }
    if (typeof here !== "object" || here === null) continue;

    const kind: unknown = (here as { kind?: unknown }).kind;
    if (typeof kind === "string") {
      const refusal = REFUSED.get(kind);
      if (refusal !== undefined) {
        throw new AppError({
          kind: "invalid",
          code: refusal.code,
          message: refusal.message,
        });
      }
      if (!KNOWN.has(kind)) {
        throw new AppError({
          kind: "internal",
          code: "query_node_unknown",
          // The name of the node is of Kysely and of the query's shape, never of a value
          // in it, so it may be said: it is the one thing that makes this error actionable.
          message: `The filter by customer does not know this kind of node: ${kind}.`,
        });
      }
    }
    left.push(...Object.values(here));
  }
}

/** The joins where a row of the joined table comes back only when the `on` holds. */
const HELD_BY_THE_ON: ReadonlySet<string> = new Set(["InnerJoin", "LeftJoin"]);

/** The joins that answer rows with nothing on the left. */
const LEAVES_THE_LEFT_EMPTY: ReadonlySet<string> = new Set(["RightJoin", "FullJoin"]);

/** The tree with the filter in it. */
class ByCustomer extends OperationNodeTransformer {
  readonly #filtering: Filtering;
  /**
   * The names that stand for a query and not for a table of the project, one layer for
   * each query being walked. A common table expression is a relation made by the query
   * itself: its own body is filtered where it reads the tables, and the name it is read
   * by afterwards is **not** filtered again, because what it hands out is whatever it
   * selected and need not carry the column at all. The layers are what keeps a table
   * called `note` filtered in a query where some other query has a `note` of its own.
   *
   * A layer fills as the expressions are walked, in the order the database makes them
   * known: on Postgres an expression sees the ones before it, and not itself, unless the
   * `with` is recursive; on SQLite it sees them all. A name that is not known yet is taken for the table it would be.
   */
  readonly #named: string[][] = [];

  constructor(filtering: Filtering) {
    super();
    this.#filtering = filtering;
  }

  protected override transformSelectQuery(node: SelectQueryNode): SelectQueryNode {
    return this.#inScope(node, (rest) => {
      const after = super.transformSelectQuery(rest);
      if (after.from === undefined) return after;
      const { froms, names } = this.#read(after.from.froms, after.joins);
      const read = { ...after, from: { ...after.from, froms } };
      return this.#whereFor(this.#joined(read), names);
    });
  }

  protected override transformUpdateQuery(node: UpdateQueryNode): UpdateQueryNode {
    return this.#inScope(node, (rest) => {
      const after = super.transformUpdateQuery(rest);
      this.#refuseAChangeOfCustomer(after.updates);
      const written = this.#namesWritten(after.table === undefined ? [] : [after.table]);
      if (after.from === undefined) return this.#whereFor(this.#joined(after), written);
      const { froms, names } = this.#read(after.from.froms, after.joins);
      const read = { ...after, from: { ...after.from, froms } };
      return this.#whereFor(this.#joined(read), [...written, ...names]);
    });
  }

  protected override transformDeleteQuery(node: DeleteQueryNode): DeleteQueryNode {
    return this.#inScope(node, (rest) => {
      const after = super.transformDeleteQuery(rest);
      const written = this.#namesWritten(after.from.froms);
      if (after.using === undefined) return this.#whereFor(this.#joined(after), written);
      const { froms, names } = this.#read(after.using.tables, after.joins);
      const read = { ...after, using: { ...after.using, tables: froms } };
      return this.#whereFor(this.#joined(read), [...written, ...names]);
    });
  }

  protected override transformInsertQuery(node: InsertQueryNode): InsertQueryNode {
    return this.#inScope(node, (rest) => {
      const after = super.transformInsertQuery(rest);
      const [into] = this.#namesWritten(after.into === undefined ? [] : [after.into]);
      return into === undefined ? after : this.#insert(after, into);
    });
  }

  /**
   * One query's walk, with the names its own `with` makes known while it lasts.
   *
   * The `with` is walked first and on its own: what the rest of the query reads can only
   * be told once every name of it is known, and each of its expressions knows fewer.
   */
  #inScope<Q extends { readonly with?: WithNode }>(node: Q, walk: (rest: Q) => Q): Q {
    const { with: With, ...rest } = node;
    const known: string[] = [];
    this.#named.push(known);
    try {
      if (With === undefined) return walk(node);
      const walked = this.#expressions(With, known);
      return { ...walk(rest as Q), with: walked };
    } finally {
      this.#named.pop();
    }
  }

  /** The expressions of a `with`, each walked knowing only the names the database would. */
  #expressions(With: WithNode, known: string[]): WithNode {
    const all = With.recursive === true || this.#filtering.everyNameKnown === true;
    if (all) known.push(...With.expressions.map(madeBy));
    const expressions = With.expressions.map((expression) => {
      const walked = this.transformNode(expression);
      known.push(madeBy(expression));
      return walked;
    });
    return { ...With, expressions };
  }

  /** Whether a name with no schema stands, here, for a query and not for a table. */
  #isAQuery(table: SchemableIdentifierNode): boolean {
    if (table.schema !== undefined) return false;
    return this.#named.some((layer) => layer.includes(table.identifier.name));
  }

  /**
   * Whether this table was declared as one of no customer.
   *
   * A declaration with no schema is of `public`, which is how the start of a service reads
   * it too: a table of that name in another schema is another table, and is filtered.
   */
  #isOfNoCustomer({ schema, identifier }: SchemableIdentifierNode): boolean {
    const declared = this.#filtering.withoutCustomer;
    if (schema === undefined) return declared.has(identifier.name);
    if (declared.has(`${schema.name}.${identifier.name}`)) return true;
    return schema.name === "public" && declared.has(identifier.name);
  }

  /** `<name>.customer_ref = <the customer>`, for one table or alias of the query. */
  #condition(name: string): OperationNode {
    return BinaryOperationNode.create(
      ReferenceNode.create(ColumnNode.create(COLUMN), TableNode.create(name)),
      OperatorNode.create("="),
      ValueNode.create(this.#filtering.customerRef),
    );
  }

  /**
   * The table a query **reads** here, where it is one that has to be filtered. That is
   * decided by the table and never by the name, which is whatever the query chose to
   * call it.
   *
   * A `from` that is a subquery is not one of them — the subquery was filtered by itself,
   * and the rows it hands out may not even carry the column. Neither is a common table
   * expression, for the same reason.
   */
  #toFilter(from: OperationNode): Named | undefined {
    const named = tableOf(from);
    if (named === undefined) {
      refuseWhatMayBeATable(from);
      return undefined;
    }
    if (this.#isAQuery(named.table) || this.#isOfNoCustomer(named.table)) return undefined;
    return named;
  }

  /**
   * What a query reads from, and the names its `where` has to hold to the customer.
   *
   * A `where` runs after the joins. A right or a full join answers rows that have nothing
   * on the left, and a condition on the left there would take those rows away too. So
   * beside one of those joins a table is read through a query of its own, which hands
   * out only the rows of the customer, and the `where` has nothing left to say.
   */
  #read(
    froms: readonly OperationNode[],
    joins: readonly JoinNode[] | undefined,
  ): { readonly froms: readonly OperationNode[]; readonly names: readonly string[] } {
    if (joins?.some((join) => LEAVES_THE_LEFT_EMPTY.has(join.joinType)) === true) {
      return { froms: froms.map((from) => this.#ownRowsOf(from)), names: [] };
    }
    const names = froms.map((from) => this.#toFilter(from)?.name);
    return { froms, names: names.filter((name) => name !== undefined) };
  }

  /** `(select * from <table> where <the condition>) as <name>`, or what was there. */
  #ownRowsOf(from: OperationNode): OperationNode {
    const named = this.#toFilter(from);
    if (named === undefined) return from;
    const { table, name } = named;
    if (table.schema !== undefined && TableNode.is(from)) {
      throw new AppError({
        kind: "internal",
        code: "query_node_unknown",
        message:
          "A table named with its schema needs another name, given with `as`, in this kind of join.",
      });
    }
    const rows = QueryNode.cloneWithWhere(
      SelectQueryNode.cloneWithSelections(
        SelectQueryNode.createFrom([{ kind: "TableNode", table } as TableNode]),
        [SelectionNode.createSelectAll()],
      ),
      this.#condition(table.identifier.name),
    );
    return AliasNode.create(rows, IdentifierNode.create(name));
  }

  /**
   * The names a condition is written against, for what a query **writes**. The target of a write is a table, whatever the
   * `with` beside it calls its own expressions, so those names are not asked about here.
   */
  #namesWritten(targets: readonly OperationNode[]): readonly string[] {
    const names: string[] = [];
    for (const target of targets) {
      const named = tableOf(target);
      if (named === undefined) throw unreadable(target);
      if (!this.#isOfNoCustomer(named.table)) names.push(named.name);
    }
    return names;
  }

  /**
   * The query with each of its joins filtered.
   *
   * In an inner and in a left join the condition goes in the `on`, so that a left join
   * stays a left join. In every other kind the `on` does not decide which rows of the
   * joined table come back, or there is none, and the table is read through a query of
   * its own.
   */
  #joined<Q extends { readonly joins?: readonly JoinNode[] }>(node: Q): Q {
    if (node.joins === undefined) return node;
    const joins = node.joins.map((join) => {
      if (!HELD_BY_THE_ON.has(join.joinType)) {
        return { ...join, table: this.#ownRowsOf(join.table) };
      }
      const name = this.#toFilter(join.table)?.name;
      if (name === undefined) return join;
      const condition = this.#condition(name);
      if (alreadySays(join.on?.on, condition)) return join;
      return JoinNode.cloneWithOn(join, condition);
    });
    return { ...node, joins };
  }

  /**
   * The query with one condition for each of its own tables, joined by `and`.
   *
   * A condition that is already there is not written twice. A project that builds a
   * subquery from the same filtered client hands over a tree the plugin has already been
   * through — `toOperationNode()` of Kysely runs the plugins — and `where c = ? and c = ?`
   * is the same query said twice.
   */
  #whereFor<Q extends SelectQueryNode | UpdateQueryNode | DeleteQueryNode>(
    node: Q,
    names: readonly string[],
  ): Q {
    let answer = node;
    for (const name of names) {
      const condition = this.#condition(name);
      if (alreadySays(answer.where?.where, condition)) continue;
      answer = QueryNode.cloneWithWhere(answer, condition) as Q;
    }
    return answer;
  }

  /** A `set customer_ref = ...` is a row of one customer being given to another. */
  #refuseAChangeOfCustomer(updates: readonly ColumnUpdateNode[] | undefined): void {
    for (const update of updates ?? []) {
      if (ColumnNode.is(update.column) && update.column.column.name === COLUMN) {
        throw new AppError({
          kind: "invalid",
          code: "customer_change_refused",
          message: "A row is not moved from one customer to another by a write.",
          fields: [COLUMN],
        });
      }
    }
  }

  /** The insert, with the customer filled in or the row refused. */
  #insert(node: InsertQueryNode, into: string): InsertQueryNode {
    // What is written from a query, or in place of whatever is there, is a set of rows
    // whose customer cannot be read before the database runs it.
    if (node.values !== undefined && !isValues(node.values)) {
      throw refusedSource();
    }
    if (node.replace === true || node.orAction !== undefined) {
      throw refusedSource();
    }

    const conflicted = node.onConflict;
    if (conflicted !== undefined) {
      this.#refuseAChangeOfCustomer(conflicted.updates);
    }
    const onConflict =
      conflicted?.updates === undefined
        ? conflicted
        : OnConflictNode.cloneWithUpdateWhere(conflicted, this.#condition(into));

    const values = node.values;
    // `default values` is one row that names no customer and gives nothing to write one
    // into. Letting it through would be an insert with no customer at all.
    if (values === undefined) throw refusedSource();

    const columns = node.columns ?? [];
    const at = columns.findIndex((column) => column.column.name === COLUMN);
    const rows = values.values.map((row) => this.#row(row, at));
    const props = {
      columns: at === -1 ? [...columns, ColumnNode.create(COLUMN)] : columns,
      values: { ...values, values: rows },
      ...(onConflict === undefined ? {} : { onConflict }),
    };
    return InsertQueryNode.cloneWith(node, props);
  }

  /** One row, with the customer appended where it was absent and checked where it was not. */
  #row(row: OperationNode, at: number): OperationNode {
    const ref = this.#filtering.customerRef;
    if (PrimitiveValueListNode.is(row)) {
      if (at === -1) return PrimitiveValueListNode.create([...row.values, ref]);
      if (row.values[at] !== ref) throw mismatched();
      return row;
    }
    if (ValueListNode.is(row)) {
      if (at === -1) return ValueListNode.create([...row.values, ValueNode.create(ref)]);
      const said = row.values[at];
      // A value the filter cannot read is a value it cannot answer for.
      if (said === undefined || !ValueNode.is(said) || said.value !== ref) throw mismatched();
      return row;
    }
    // A row that is neither list is `default values` and names no customer of its own.
    throw mismatched();
  }
}

/** The name an expression of a `with` makes, which stands for a query and not for a table. */
function madeBy(expression: CommonTableExpressionNode): string {
  return expression.name.table.table.identifier.name;
}

/** Whether a tree of conditions already holds this very one. */
function alreadySays(where: OperationNode | undefined, condition: OperationNode): boolean {
  if (where === undefined) return false;
  if (sameNode(where, condition)) return true;
  if (where.kind !== "AndNode") return false;
  const both = where as unknown as { left: OperationNode; right: OperationNode };
  return alreadySays(both.left, condition) || alreadySays(both.right, condition);
}

/**
 * Two nodes that say the same thing, compared by what they hold and not by identity.
 *
 * A field that is absent and a field that is there holding nothing are the same node to a
 * database, and the transformer of Kysely writes the second where the builder wrote the
 * first. Comparing the keys as they stand calls those two nodes different, and the
 * condition is then written a second time — measured, with the keys as they stand, on a
 * common table expression that joins: three conditions where two say everything.
 */
function sameNode(one: unknown, other: unknown): boolean {
  if (one === other) return true;
  if (typeof one !== "object" || typeof other !== "object" || one === null || other === null) {
    return false;
  }
  const here = one as Record<string, unknown>;
  const there = other as Record<string, unknown>;
  const names = new Set([...saidIn(here), ...saidIn(there)]);
  return [...names].every((name) => sameNode(here[name], there[name]));
}

/** The names of one node that hold something. */
function saidIn(node: Record<string, unknown>): string[] {
  return Object.keys(node).filter((name) => node[name] !== undefined);
}

/** A table of a query: which one it is, and the name the query knows it by. */
interface Named {
  readonly table: SchemableIdentifierNode;
  readonly name: string;
}

/** The table a node names, or nothing where it names none. */
function tableOf(node: OperationNode): Named | undefined {
  if (TableNode.is(node)) return { table: node.table, name: node.table.identifier.name };
  if (AliasNode.is(node) && TableNode.is(node.node) && IdentifierNode.is(node.alias)) {
    return { table: node.node.table, name: node.alias.name };
  }
  return undefined;
}

/**
 * What a query may read that is no table: a query of its own, which was filtered where it
 * stands, a list of values, and what a function answers.
 */
const NO_TABLE: ReadonlySet<string> = new Set([
  "AggregateFunctionNode",
  "FunctionNode",
  "SelectQueryNode",
  "ValuesNode",
]);

/** Stops at a source that is neither a table nor one of the kinds that hold none. */
function refuseWhatMayBeATable(from: OperationNode): void {
  let node = AliasNode.is(from) ? from.node : from;
  while (ParensNode.is(node)) node = node.node;
  if (!NO_TABLE.has(node.kind)) throw unreadable(node);
}

function unreadable(node: OperationNode): AppError {
  return new AppError({
    kind: "internal",
    code: "query_node_unknown",
    message: `The filter by customer cannot tell which table this node names: ${node.kind}.`,
  });
}

function isValues(
  node: OperationNode,
): node is { kind: "ValuesNode"; values: readonly OperationNode[] } {
  return node.kind === "ValuesNode";
}

function refusedSource(): AppError {
  return new AppError({
    kind: "invalid",
    code: "insert_source_refused",
    message: "The customer of each row of this insert cannot be read before it runs.",
  });
}

function mismatched(): AppError {
  return new AppError({
    kind: "invalid",
    code: "customer_mismatch",
    message: "A row of this insert belongs to another customer, or to none.",
    fields: [COLUMN],
  });
}

/** The customer of a context, or the refusal that a database of one customer needs one. */
export function customerOf(context: Context): string {
  const ref = context.customerRef;
  // Nothing but spaces is no customer either: every context that arrived blank would share
  // the same rows.
  if (ref === null || ref.trim() === "") {
    throw new AppError({
      kind: "internal",
      code: "customer_required",
      message: "This context carries no customer, and a database of one customer needs one.",
    });
  }
  return ref;
}

/** The reason a query runs across every customer, which is never nothing. */
export function reasonOf(reason: string): string {
  if (reason.trim() === "") {
    throw new AppError({
      kind: "invalid",
      code: "across_reason_missing",
      message: "A query across every customer says why, and the reason goes to the log.",
      fields: ["reason"],
    });
  }
  return reason;
}

/**
 * The two databases of a store, over the client the store makes for a context.
 *
 * Neither is a client of its own: both are that client, with the query builder swapped for
 * one that carries the filter, or left as it was. Everything else — the limit of time, the
 * transaction, the connection the context is lending — is the same code, because it is the
 * same object. On Postgres the context decides which connection that is, so the database
 * is asked for **per context** and never made once and kept.
 */
export function customersOf<Tables, Db extends Database<Tables>>(
  databaseFor: (context: Context) => Db,
  compiler: Kysely<Tables>,
  options: {
    readonly withoutCustomer?: readonly string[] | undefined;
    /**
     * How a query that goes over every customer is sent, which is a user of its own on
     * Postgres. Absent, `across()` is refused rather than quietly served by the user of
     * the routes: that user is held to a customer by the policies, so it would answer the
     * rows of one customer to a question asked about all of them — a wrong answer that
     * reads like a right one.
     */
    readonly acrossWith?: ((context: Context) => Db) | undefined;
    /** See {@link Filtering.everyNameKnown}: on for D1, which is SQLite. */
    readonly everyNameKnown?: boolean;
    /**
     * Off, the filter is not put into the query. It is here for the tests that prove each
     * form of query reads another customer's rows **without** it: a form that still passes
     * with the filter gone was never testing the filter. It is not an option of `openD1`
     * or of `openPostgres`, and nothing outside this package can reach it.
     */
    readonly filtering?: boolean;
  },
): Customers<Tables, Db> {
  const withoutCustomer = new Set(options.withoutCustomer ?? []);
  const filtering = options.filtering ?? true;
  const everyNameKnown = options.everyNameKnown ?? false;
  const built: BuiltFor = { queries: new WeakMap(), steps: new WeakMap() };

  return {
    for(context: Context): Db {
      const customerRef = customerOf(context);
      const database = databaseFor(context);
      if (!filtering) return database;
      const filter = filterFor({ customerRef, withoutCustomer, everyNameKnown });
      const query = compiler.withPlugin({
        ...filter,
        transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
          const node = filter.transformQuery(args);
          built.queries.set(node, customerRef);
          return node;
        },
      });
      return boundTo(database, query, built, customerRef);
    },
    across(context: Context, reason: string): Db {
      const said = reasonOf(reason);
      const sending = options.acrossWith;
      if (sending === undefined) {
        throw new AppError({
          kind: "not_configured",
          code: "across_not_available",
          message: "This store has no credential for queries across every customer.",
        });
      }
      context.log.log("info", "database_across", {
        reason: said,
        actor: context.actor === null ? null : `${context.actor.type}:${context.actor.id}`,
      });
      return sending(context);
    },
  };
}

/** What the databases of one store built, each with the customer it was built for. */
interface BuiltFor {
  readonly queries: WeakMap<object, string>;
  readonly steps: WeakMap<object, string>;
}

/**
 * The same client, building its queries with another Kysely, and running only those.
 *
 * What runs is what this database built. A query built by `across()`, or by the database of
 * another customer, says nothing of the customer in hand, and it is refused instead of
 * sent. It is asked of the tree that was compiled, which the filter wrote down when it
 * made it. This stops a mistake, and not somebody who builds a query by hand to pass.
 *
 * The `transaction()` of Postgres is the one place where this is not a copy of one field:
 * the client inside a transaction has a query builder of its own, and left alone it would
 * be the one with no filter in it. A query built in there would go to the database with
 * every customer's rows in reach, inside a transaction the project believed was bound to
 * one. So the builder is swapped there too, on the way in.
 */
function boundTo<Tables, Db extends Database<Tables>>(
  database: Db,
  query: Kysely<Tables>,
  built: BuiltFor,
  customerRef: string,
): Db {
  const only = <Q extends Compilable<unknown>>(asked: Q): Q =>
    // Compiled where the client asks for it, and once, so that what was looked at is what
    // is sent.
    ({
      compile() {
        const compiled = asked.compile();
        if (built.queries.get(compiled.query) !== customerRef) throw ofAnother();
        return compiled;
      },
    }) as unknown as Q;

  const bound = (inner: Database<Tables>): Database<Tables> => ({
    ...inner,
    query,
    run: (asked) => inner.run(only(asked)),
    async atomic(steps) {
      await inner.atomic(
        steps.map((step) => {
          if (isCompilable(step)) return only(step);
          if (built.steps.get(step) !== customerRef) throw statementUnknown();
          return step;
        }),
      );
    },
    expectRows(asked, rows, code): Statement {
      const step = inner.expectRows(only(asked), rows, code);
      built.steps.set(step, customerRef);
      return step;
    },
  });

  const transaction = (database as { transaction?: Transacts<Tables> }).transaction;
  if (transaction === undefined) return bound(database) as Db;
  const inside = <T>(work: (tx: Database<Tables>) => Promise<T>): Promise<T> =>
    transaction((tx: Database<Tables>) => work(bound(tx)));
  return { ...bound(database), transaction: inside } as unknown as Db;
}

/** A query, told from a step of `atomic()` by what it can do. */
function isCompilable(step: Compilable<unknown> | Statement): step is Compilable<unknown> {
  return typeof (step as { compile?: unknown }).compile === "function";
}

function ofAnother(): AppError {
  return new AppError({
    kind: "invalid",
    code: "customer_mismatch",
    message: "This query was not built by the database of this customer.",
  });
}

/** What `PostgresDatabase` adds, named here without this file knowing which client it is. */
type Transacts<Tables> = <T>(work: (tx: Database<Tables>) => Promise<T>) => Promise<T>;
