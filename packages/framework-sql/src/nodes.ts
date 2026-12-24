/**
 * Every kind of node Kysely can put in a query, said once: the ones the filter by customer
 * knows how to walk, and the ones it refuses.
 *
 * The point of the second list is the first one's honesty. A filter that walked a tree and
 * passed over what it did not recognise would answer "filtered" for a query it had not
 * read, and the day Kysely gains a node — a new clause, a new operator — that query would
 * go to the database with no filter in it and nothing would say a word. So a kind that is
 * in neither list stops the query, and `test/nodes.test.ts` reads what `kysely` exports at
 * run time and fails when a name is in neither list. A new version of Kysely breaks the
 * build, which is the only moment anybody is in a position to decide what the new node means.
 */

/** What a refused kind answers, and why. */
export interface Refusal {
  readonly code: string;
  readonly message: string;
}

const RAW: Refusal = {
  code: "raw_sql_refused",
  message: "A database of one customer takes no plain SQL: the filter cannot read it.",
};

const SCHEMA: Refusal = {
  code: "schema_refused",
  message: "A database of one customer does not change the schema: migrations do that.",
};

/**
 * The kinds the filter refuses by name.
 *
 * Plain SQL is refused because the filter cannot read it, and what it cannot read it
 * cannot promise anything about — the one thing worse than no filter is one that answers
 * for a query it did not understand. `merge` is refused for the same reason it is hard to
 * filter: it reads one table to write another, and the customer of each side is not one
 * condition. The schema is refused because a database bound to a customer is not where a
 * table is made or dropped.
 */
export const REFUSED: ReadonlyMap<string, Refusal> = new Map([
  ["RawNode", RAW],
  ["MergeQueryNode", RAW],
  ["MatchedNode", RAW],
  ["WhenNode", RAW],
  ["AddColumnNode", SCHEMA],
  ["AddConstraintNode", SCHEMA],
  ["AddIndexNode", SCHEMA],
  ["AddValueNode", SCHEMA],
  ["AlterColumnNode", SCHEMA],
  ["AlterTableNode", SCHEMA],
  ["AlterTypeNode", SCHEMA],
  ["CheckConstraintNode", SCHEMA],
  ["ColumnDefinitionNode", SCHEMA],
  ["CreateIndexNode", SCHEMA],
  ["CreateSchemaNode", SCHEMA],
  ["CreateTableNode", SCHEMA],
  ["CreateTypeNode", SCHEMA],
  ["CreateViewNode", SCHEMA],
  ["DataTypeNode", SCHEMA],
  ["DefaultValueNode", SCHEMA],
  ["DropColumnNode", SCHEMA],
  ["DropConstraintNode", SCHEMA],
  ["DropIndexNode", SCHEMA],
  ["DropSchemaNode", SCHEMA],
  ["DropTableNode", SCHEMA],
  ["DropTypeNode", SCHEMA],
  ["DropViewNode", SCHEMA],
  ["ForeignKeyConstraintNode", SCHEMA],
  ["GeneratedNode", SCHEMA],
  ["ModifyColumnNode", SCHEMA],
  ["PrimaryKeyConstraintNode", SCHEMA],
  ["ReferencesNode", SCHEMA],
  ["RefreshMaterializedViewNode", SCHEMA],
  ["RenameColumnNode", SCHEMA],
  ["RenameConstraintNode", SCHEMA],
  ["RenameValueNode", SCHEMA],
  ["UniqueConstraintNode", SCHEMA],
]);

/**
 * The kinds the filter walks.
 *
 * Being here says only that the filter knows what the node is and where its children are,
 * never that the node is harmless: a `SelectQueryNode` is here and is the one that gains a
 * `where`.
 */
export const KNOWN: ReadonlySet<string> = new Set([
  "AggregateFunctionNode",
  "AliasNode",
  "AndNode",
  "BinaryOperationNode",
  "CaseNode",
  "CastNode",
  "CollateNode",
  "ColumnNode",
  "ColumnUpdateNode",
  "CommonTableExpressionNameNode",
  "CommonTableExpressionNode",
  "DefaultInsertValueNode",
  "DeleteQueryNode",
  "ExplainNode",
  "FetchNode",
  "FromNode",
  "FunctionNode",
  "GroupByItemNode",
  "GroupByNode",
  "HavingNode",
  "IdentifierNode",
  "InsertQueryNode",
  "JSONOperatorChainNode",
  "JSONPathLegNode",
  "JSONPathNode",
  "JSONReferenceNode",
  "JoinNode",
  "LimitNode",
  "ListNode",
  "OffsetNode",
  "OnConflictNode",
  "OnDuplicateKeyNode",
  "OnNode",
  "OperatorNode",
  "OrActionNode",
  "OrNode",
  "OrderByItemNode",
  "OrderByNode",
  "OutputNode",
  "OverNode",
  "ParensNode",
  "PartitionByItemNode",
  "PartitionByNode",
  "PrimitiveValueListNode",
  "ReferenceNode",
  "ReturningNode",
  "SchemableIdentifierNode",
  "SelectAllNode",
  "SelectModifierNode",
  "SelectQueryNode",
  "SelectionNode",
  "SetOperationNode",
  "TableNode",
  "TopNode",
  "TupleNode",
  "UnaryOperationNode",
  "UpdateQueryNode",
  "UsingNode",
  "ValueListNode",
  "ValueNode",
  "ValuesNode",
  "WhereNode",
  "WithNode",
]);

/**
 * Names `kysely` exports that end in `Node` and are no kind of node at all.
 *
 * `QueryNode` is the one: it is the helper that answers whether a node is a query of some
 * kind, and no node ever carries `kind: "QueryNode"`. It is written here, by name, so that
 * the test which compares the two lists above with what Kysely exports has nothing left
 * over that it had to pass over quietly.
 */
export const NOT_A_KIND: ReadonlySet<string> = new Set(["QueryNode"]);
