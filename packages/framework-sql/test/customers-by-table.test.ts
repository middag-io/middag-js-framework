/**
 * Which table a query names, read from the SQL the filter lets out: a schema, the order in
 * which the names of a `with` become known, and the shapes that name no table for sure.
 *
 * No database is asked here. What the two databases answer is in the two files beside this
 * one, `customers-by-table.node.test.ts` and `customers-by-table.workers.test.ts`.
 */
import { expect, test } from "vitest";
import {
  AliasNode,
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  SelectQueryNode,
  TableNode,
  ValueNode,
} from "kysely";
import type { OperationNode, RootOperationNode } from "kysely";
import { filterFor } from "../src/customers.js";

interface Row {
  id: string;
}
interface Tables {
  memo: Row;
  memo_tag: Row;
  catalogue: Row;
  plan: Row;
  "public.memo": Row;
  "public.catalogue": Row;
  "public.plan": Row;
  "other.catalogue": Row;
}

const filter = filterFor({
  customerRef: "a",
  withoutCustomer: new Set(["catalogue", "public.plan"]),
});

const query = new Kysely<Tables>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (db) => new PostgresIntrospector(db),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
}).withPlugin(filter);

/** The names a condition was written against, in the order they stand in the SQL. */
function filtered(built: { compile(): { sql: string } }): string[] {
  return [...built.compile().sql.matchAll(/"(\w+)"\."customer_ref" = /g)].map(
    (found) => found[1] as string,
  );
}

test("a table named with its schema is that table, whatever a `with` beside it is called", () => {
  const beside = query.with("memo", (q) => q.selectFrom("catalogue").select("id"));
  expect(filtered(beside.selectFrom("public.memo").select("id"))).toEqual(["memo"]);
  expect(filtered(beside.selectFrom("memo").select("id"))).toEqual([]);
});

test("a table is of no customer in the schema it was declared in, and in no other", () => {
  expect(filtered(query.selectFrom("catalogue").select("id"))).toEqual([]);
  expect(filtered(query.selectFrom("public.catalogue").select("id"))).toEqual([]);
  expect(filtered(query.selectFrom("public.plan").select("id"))).toEqual([]);
  expect(filtered(query.selectFrom("other.catalogue").select("id"))).toEqual(["catalogue"]);
  expect(filtered(query.withSchema("other").selectFrom("catalogue").select("id"))).toEqual([
    "catalogue",
  ]);
});

test("an expression of a `with` knows the ones before it, and not itself nor the next", () => {
  const built = query
    .with("first", (q) => q.selectFrom("memo").select("id"))
    .with("memo", (q) =>
      q.selectFrom("memo").innerJoin("first", "first.id", "memo.id").select("memo.id"),
    )
    .with("last", (q) => q.selectFrom("memo").select("id"))
    .selectFrom("last")
    .select("id");
  // The table twice, in `first` and in `memo`, and then never: `last` reads the second one.
  expect(filtered(built)).toEqual(["memo", "memo"]);
});

test("the names of a `with` end with the query that made them", () => {
  const built = query
    .selectFrom("memo")
    .select("id")
    .where("id", "in", (eb) =>
      eb
        .selectFrom(
          query
            .with("memo", (q) => q.selectFrom("catalogue").select("id"))
            .selectFrom("memo")
            .select("id")
            .as("inside"),
        )
        .select("inside.id"),
    );
  // The one inside is the expression, and the one outside is the table.
  expect(filtered(built)).toEqual(["memo"]);
});

test("a recursive `with` knows every name of it from the start", () => {
  const built = query
    .withRecursive("tree", (q) =>
      q.selectFrom("memo").select("id").unionAll(q.selectFrom("tree").select("tree.id")),
    )
    .selectFrom("tree")
    .select("id");
  expect(filtered(built)).toEqual(["memo"]);
});

test("a table with its schema is asked for a name of its own in a right join", () => {
  const bare = query
    .selectFrom("catalogue")
    .rightJoin("public.memo", "public.memo.id", "catalogue.id");
  expect(() => bare.select("catalogue.id").compile()).toThrow(/needs another name/);

  const named = query.selectFrom("catalogue").rightJoin("public.memo as m", "m.id", "catalogue.id");
  expect(filtered(named.select("m.id"))).toEqual(["memo"]);
});

test("a query filtered twice says the same thing once, in every kind of join", () => {
  const left = query.selectFrom("memo as m");
  const every = {
    inner: left.innerJoin("memo_tag as t", "t.id", "m.id").select("m.id"),
    left: left.leftJoin("memo_tag as t", "t.id", "m.id").select("m.id"),
    right: left.rightJoin("memo_tag as t", "t.id", "m.id").select("m.id"),
    full: left.fullJoin("memo_tag as t", "t.id", "m.id").select("m.id"),
  };
  for (const [kind, built] of Object.entries(every)) {
    const once = built.toOperationNode();
    const twice = filter.transformQuery({ node: once, queryId: { queryId: "one" } });
    expect(JSON.stringify(twice).match(/customer_ref/g)?.length, kind).toBe(2);
  }
});

/** A tree no builder writes, or one a project makes by hand with a node of its own. */
function refusalOf(node: unknown): unknown {
  try {
    filter.transformQuery({ node: node as RootOperationNode, queryId: { queryId: "one" } });
  } catch (error) {
    return (error as { code?: unknown }).code;
  }
  return "it answered";
}

const reading = (from: OperationNode): SelectQueryNode => SelectQueryNode.createFrom([from]);
const memo = TableNode.create("memo");

test("a source that may be a table, and does not say which, is refused", () => {
  const parens = { kind: "ParensNode", node: memo } as unknown as OperationNode;
  const byColumn = query.selectFrom((eb) => eb.ref("memo" as never).as("mine") as never);
  expect(() => byColumn.compile()).toThrow(/cannot tell which table/);
  expect(refusalOf(reading(parens))).toBe("query_node_unknown");
  // A name of an alias that is not a name.
  expect(refusalOf(reading(AliasNode.create(memo, ValueNode.create("mine"))))).toBe(
    "query_node_unknown",
  );
});

test("a write to anything but a table is refused", () => {
  const list = { kind: "ListNode", items: [memo] };
  expect(refusalOf({ kind: "UpdateQueryNode", table: list })).toBe("query_node_unknown");
});

test("a query in parentheses and what a function answers are read as they are", () => {
  const parens = { kind: "ParensNode", node: reading(memo) } as unknown as OperationNode;
  expect(refusalOf(reading(parens))).toBe("it answered");
  const rows = query
    .selectFrom((eb) => eb.fn<Row>("json_each", [eb.val("[]")]).as("each") as never)
    .selectAll();
  expect(filtered(rows)).toEqual([]);
});
