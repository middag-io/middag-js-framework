/**
 * The two lists of `src/nodes.ts`, held against what Kysely actually exports.
 *
 * A filter that walks a tree and passes over what it does not recognise answers "filtered"
 * for a query it has not read. The lists are what stop that, and this file is what stops
 * the lists from going quietly out of date: it reads the names at run time, from the
 * package itself, so the day Kysely gains a node this test fails and somebody has to say
 * what the new node means.
 */
import { expect, test } from "vitest";
import * as kysely from "kysely";
import type { OperationNode, RootOperationNode } from "kysely";
import { isAppError } from "@middag-io/framework";
import type { AppError } from "@middag-io/framework";
import { KNOWN, NOT_A_KIND, REFUSED } from "../src/nodes.js";
import { filterFor } from "../src/customers.js";

/** Every name of the package that ends in `Node`, as it is at run time. */
const exported = Object.keys(kysely)
  .filter((name) => name.endsWith("Node"))
  .sort();

const filter = filterFor({ customerRef: "a", withoutCustomer: new Set() });

function refusedBy(node: RootOperationNode): AppError {
  try {
    filter.transformQuery({ node, queryId: { queryId: "one" } });
  } catch (error) {
    expect(isAppError(error), `not an AppError: ${String(error)}`).toBe(true);
    return error as AppError;
  }
  throw new Error("it answered where it had to refuse");
}

test("every node Kysely exports is in one of the lists, by name", () => {
  const unplaced = exported.filter(
    (name) => !KNOWN.has(name) && !REFUSED.has(name) && !NOT_A_KIND.has(name),
  );
  // Named, and never counted: whoever reads this failure has to decide what the new node
  // means for the filter, and the name is the whole of what they need to start.
  expect(unplaced).toEqual([]);
});

test("and every name in the lists is one Kysely still exports", () => {
  const gone = [...KNOWN, ...REFUSED.keys(), ...NOT_A_KIND].filter(
    (name) => !exported.includes(name),
  );
  expect(gone).toEqual([]);
});

test("the lists say something about all 101 of them, and overlap in none", () => {
  expect(exported.length).toBe(KNOWN.size + REFUSED.size + NOT_A_KIND.size);
  const twice = [...KNOWN].filter((name) => REFUSED.has(name) || NOT_A_KIND.has(name));
  expect(twice).toEqual([]);
});

test("a kind of node that is in neither list stops the query", () => {
  // What a version of Kysely that is not out yet looks like from here.
  const node = {
    kind: "SelectQueryNode",
    from: { kind: "FromNode", froms: [{ kind: "SomethingNewNode", name: "whatever" }] },
  } as unknown as RootOperationNode;

  const refused = refusedBy(node);
  expect(refused.code).toBe("query_node_unknown");
  expect(refused.kind).toBe("internal");
  // The name of the kind is of Kysely and of the shape of the query, never of a value in
  // it, so it may be said — and it is the whole of what makes this error worth reading.
  expect(refused.message).toContain("SomethingNewNode");
});

test("plain SQL is refused wherever it is, and not only as the whole query", () => {
  const raw = {
    kind: "RawNode",
    sqlFragments: ["1 = 1"],
    parameters: [],
  } as unknown as OperationNode;
  const node = {
    kind: "SelectQueryNode",
    from: {
      kind: "FromNode",
      froms: [
        {
          kind: "TableNode",
          table: {
            kind: "SchemableIdentifierNode",
            identifier: { kind: "IdentifierNode", name: "note" },
          },
        },
      ],
    },
    where: { kind: "WhereNode", where: raw },
  } as unknown as RootOperationNode;

  expect(refusedBy(node).code).toBe("raw_sql_refused");
});

test("the schema is not changed from a database of one customer", () => {
  const node = {
    kind: "CreateTableNode",
    table: {
      kind: "TableNode",
      table: {
        kind: "SchemableIdentifierNode",
        identifier: { kind: "IdentifierNode", name: "note" },
      },
    },
  } as unknown as RootOperationNode;

  const refused = refusedBy(node);
  expect(refused.code).toBe("schema_refused");
  expect(refused.kind).toBe("invalid");
});

test("merge is refused: it reads one table to write another, and that is two customers", () => {
  const node = { kind: "MergeQueryNode" } as unknown as RootOperationNode;
  expect(refusedBy(node).code).toBe("raw_sql_refused");
});

/** What the filter makes of a tree, when the tree is not one a builder would write. */
function filtered(node: RootOperationNode): RootOperationNode {
  return filter.transformQuery({ node, queryId: { queryId: "one" } });
}

test("a select with nothing to select from gains no condition, and does not fall over", () => {
  // `selectNoFrom` is not one of the methods `database.query` carries, so this tree comes
  // from nowhere a project can reach today. It is here because a filter that threw on a
  // query with no table would be a filter that decided what it had not read.
  const node = {
    kind: "SelectQueryNode",
    selections: [{ kind: "SelectionNode", selection: { kind: "ValueNode", value: 1 } }],
  } as unknown as RootOperationNode;

  expect(filtered(node)).toEqual(node);
});

test("an update of no table in particular gains no condition either", () => {
  const node = {
    kind: "UpdateQueryNode",
    updates: [
      {
        kind: "ColumnUpdateNode",
        column: { kind: "ColumnNode", column: { kind: "IdentifierNode", name: "text" } },
        value: { kind: "ValueNode", value: "x" },
      },
    ],
  } as unknown as RootOperationNode;

  expect(filtered(node)).toEqual(node);
});

test("a row of an insert that is no list of values at all is refused", () => {
  // Kysely writes rows as one of two lists. A third kind of row is a row whose customer
  // this filter cannot read, and what it cannot read it does not write a customer into.
  const node = {
    kind: "InsertQueryNode",
    into: {
      kind: "TableNode",
      table: {
        kind: "SchemableIdentifierNode",
        identifier: { kind: "IdentifierNode", name: "memo" },
      },
    },
    columns: [{ kind: "ColumnNode", column: { kind: "IdentifierNode", name: "id" } }],
    values: { kind: "ValuesNode", values: [{ kind: "DefaultInsertValueNode" }] },
  } as unknown as RootOperationNode;

  const refused = refusedBy(node);
  expect(refused.code).toBe("customer_mismatch");
});

test("a value that is an object of the project is walked past, and not taken for a node", () => {
  const node = {
    kind: "InsertQueryNode",
    into: {
      kind: "TableNode",
      table: {
        kind: "SchemableIdentifierNode",
        identifier: { kind: "IdentifierNode", name: "memo" },
      },
    },
    columns: [{ kind: "ColumnNode", column: { kind: "IdentifierNode", name: "body" } }],
    values: {
      kind: "ValuesNode",
      // A JSON column, say: an object that is a value and names no kind of node.
      values: [{ kind: "PrimitiveValueListNode", values: [{ title: "one", tags: ["a"] }] }],
    },
  } as unknown as RootOperationNode;

  expect(() => filtered(node)).not.toThrow();
});

test("trees a builder of today does not write are read, and none of them throws", () => {
  const memo = {
    kind: "TableNode",
    table: {
      kind: "SchemableIdentifierNode",
      identifier: { kind: "IdentifierNode", name: "memo" },
    },
  };
  const unwritten: Record<string, unknown> = {
    "an insert into nothing": { kind: "InsertQueryNode" },
    "a select from a query that is not even named": {
      kind: "SelectQueryNode",
      from: {
        kind: "FromNode",
        froms: [{ kind: "SelectQueryNode", from: { kind: "FromNode", froms: [memo] } }],
      },
    },
    "an update that joins": {
      kind: "UpdateQueryNode",
      table: memo,
      joins: [{ kind: "JoinNode", joinType: "InnerJoin", table: memo }],
    },
    "a delete that joins": {
      kind: "DeleteQueryNode",
      from: { kind: "FromNode", froms: [memo] },
      joins: [{ kind: "JoinNode", joinType: "InnerJoin", table: memo }],
    },
    "an insert that names no columns": {
      kind: "InsertQueryNode",
      into: memo,
      values: { kind: "ValuesNode", values: [{ kind: "PrimitiveValueListNode", values: ["n3"] }] },
    },
    "a delete that uses another table": {
      kind: "DeleteQueryNode",
      from: { kind: "FromNode", froms: [memo] },
      using: {
        kind: "UsingNode",
        tables: [
          {
            kind: "TableNode",
            table: {
              kind: "SchemableIdentifierNode",
              identifier: { kind: "IdentifierNode", name: "memo_tag" },
            },
          },
        ],
      },
    },
  };

  for (const [why, node] of Object.entries(unwritten)) {
    expect(() => filtered(node as RootOperationNode), why).not.toThrow();
  }

  // And the one that matters of those: what the filter does with the tables it did find.
  const written = JSON.stringify(
    filtered(unwritten["a delete that uses another table"] as RootOperationNode),
  );
  expect(written.match(/customer_ref/g)?.length).toBe(2);
});

test("a join on a query is left to that query, which filtered itself", () => {
  const node = {
    kind: "SelectQueryNode",
    from: {
      kind: "FromNode",
      froms: [
        {
          kind: "TableNode",
          table: {
            kind: "SchemableIdentifierNode",
            identifier: { kind: "IdentifierNode", name: "memo" },
          },
        },
      ],
    },
    joins: [
      {
        kind: "JoinNode",
        joinType: "InnerJoin",
        table: {
          kind: "AliasNode",
          node: { kind: "SelectQueryNode" },
          alias: { kind: "IdentifierNode", name: "mine" },
        },
      },
    ],
  } as unknown as RootOperationNode;

  // One condition, on the table: the name of a query stands for whatever it selected.
  expect(JSON.stringify(filtered(node)).match(/customer_ref/g)?.length).toBe(1);
});

test("the rows of an answer are not touched by the filter", async () => {
  const rows = [{ id: "n1" }];
  const answer = await filter.transformResult({
    result: { rows },
    queryId: { queryId: "one" },
  });
  expect(answer.rows).toBe(rows);
});
