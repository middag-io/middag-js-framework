/**
 * The filter by customer follows the table, whatever name the query gives it.
 *
 * One list of cases, run on a real Postgres and on D1 by the two files that import it. In
 * each of them the customer in hand is `a`, `n2`/`t2` belong to `b`, and nothing but the
 * filter stands between the two: there is no policy of the database behind it here, on
 * Postgres either, because a case the policy answers says nothing about the filter.
 */
import type { Kysely } from "kysely";
import type { Database } from "../../src/client.js";
import type { FilterTables, MemoRow } from "../../src/testing.js";

/** What each of the two databases gives the cases. */
export interface ByTableNeeds {
  /** The database of customer `a`, with `catalogue` declared as a table of no customer. */
  readonly database: Database<FilterTables>;
  /** Every row of `memo`, by `id`, read without the filter. */
  memos(): Promise<readonly MemoRow[]>;
}

export interface ByTableCase {
  readonly name: string;
  /** Said where only one of the two databases takes that form of query. */
  readonly only?: "Postgres" | "D1";
  run(needs: ByTableNeeds): Promise<unknown>;
  readonly wanted: unknown;
}

/** The statements that put the tables back, one at a time because D1 takes them so. */
export const TABLES_BACK: readonly string[] = [
  "drop table if exists memo_tag",
  "drop table if exists memo",
  "drop table if exists catalogue",
  "create table memo (id text primary key, customer_ref text not null, text text not null)",
  "create table memo_tag (id text primary key, customer_ref text not null, memo_id text not null)",
  "create table catalogue (id text primary key, name text not null)",
  "insert into memo (id, customer_ref, text) values ('n1', 'a', 'one'), ('n2', 'b', 'two')",
  // `t2` is of `b` and points at the memo of `a`, so that a join has something to find.
  "insert into memo_tag (id, customer_ref, memo_id) values ('t1', 'a', 'n1'), ('t2', 'b', 'n1')",
  "insert into catalogue (id, name) values ('p1', 'the plan')",
];

function ids(rows: readonly { id: string }[]): string[] {
  return rows.map((row) => row.id);
}

function texts(rows: readonly MemoRow[]): string[] {
  return rows.map((row) => `${row.id}:${row.text}`);
}

/** The two sides of each row of a join, in an order of their own: the databases differ. */
function pairs(rows: readonly { left: string | null; right: string | null }[]): string[] {
  return rows.map((row) => `${row.left ?? "-"}/${row.right ?? "-"}`).sort();
}

/** The code of the refusal, or that there was none. */
async function codeOf(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
    return "it answered";
  } catch (error) {
    return (error as { code?: unknown }).code;
  }
}

export const BY_TABLE: readonly ByTableCase[] = [
  {
    name: "a read follows the table, and not the name that the query gives it",
    run: async ({ database: { query, run } }) => [
      ids(await run(query.selectFrom("memo").select("id").orderBy("id"))),
      ids(await run(query.selectFrom("memo as m").select("m.id as id").orderBy("m.id"))),
      ids(
        await run(
          query
            .selectFrom("memo as catalogue")
            .select("catalogue.id as id")
            .orderBy("catalogue.id"),
        ),
      ),
    ],
    wanted: [["n1"], ["n1"], ["n1"]],
  },
  {
    name: "a common table expression does not take the filter out of a table",
    run: async ({ database: { query, run } }) => [
      ids(
        await run(
          query
            .with("other", (q) => q.selectFrom("catalogue").select("id"))
            .selectFrom("memo")
            .select("id")
            .orderBy("id"),
        ),
      ),
      ids(
        await run(
          query
            .with("other", (q) => q.selectFrom("catalogue").select("id"))
            .selectFrom("memo as other")
            .select("other.id as id")
            .orderBy("other.id"),
        ),
      ),
    ],
    wanted: [["n1"], ["n1"]],
  },
  {
    name: "a change under the name of another table reaches no other customer",
    run: async ({ database: { query, run }, memos }) => {
      await run(query.updateTable("memo as m").set({ text: "x" }).where("m.id", "=", "n2"));
      await run(
        query.updateTable("memo as catalogue").set({ text: "x" }).where("catalogue.id", "=", "n2"),
      );
      return texts(await memos());
    },
    wanted: ["n1:one", "n2:two"],
  },
  {
    name: "a change beside a common table expression of the same name reaches no other customer",
    run: async ({ database: { query, run }, memos }) => {
      await run(
        query
          .with("other", (q) => q.selectFrom("catalogue").select("id"))
          .updateTable("memo")
          .set({ text: "x" })
          .where("id", "=", "n2"),
      );
      await run(
        query
          .with("memo", (q) => q.selectFrom("catalogue").select("id"))
          .updateTable("memo")
          // The types take the name for the expression. The database takes it for the table.
          .set({ text: "x" } as never)
          .where("id", "=", "n2"),
      );
      return texts(await memos());
    },
    wanted: ["n1:one", "n2:two"],
  },
  {
    name: "a removal beside a common table expression of the same name reaches no other customer",
    run: async ({ database: { query, run }, memos }) => {
      await run(
        query
          .with("other", (q) => q.selectFrom("catalogue").select("id"))
          .deleteFrom("memo")
          .where("id", "=", "n2"),
      );
      await run(
        query
          .with("memo", (q) => q.selectFrom("catalogue").select("id"))
          .deleteFrom("memo")
          .where("id", "=", "n2"),
      );
      await run(query.deleteFrom("memo as catalogue").where("catalogue.id", "=", "n2"));
      return texts(await memos());
    },
    wanted: ["n1:one", "n2:two"],
  },
  {
    name: "a new row beside a common table expression of the same name names no other customer",
    run: async ({ database: { query, run }, memos }) => {
      const row = { id: "n3", customer_ref: "b", text: "x" };
      return [
        await codeOf(
          Promise.resolve().then(() =>
            run(
              query
                .with("other", (q) => q.selectFrom("catalogue").select("id"))
                .insertInto("memo")
                .values(row),
            ),
          ),
        ),
        await codeOf(
          Promise.resolve().then(() =>
            run(
              query
                .with("memo", (q) => q.selectFrom("catalogue").select("id"))
                .insertInto("memo")
                .values(row),
            ),
          ),
        ),
        ids(await memos()),
      ];
    },
    wanted: ["customer_mismatch", "customer_mismatch", ["n1", "n2"]],
  },
  {
    name: "a joined table is filtered under any name, and a left join stays one",
    run: async ({ database: { query, run } }) => [
      ids(
        await run(
          query
            .selectFrom("memo")
            .innerJoin("memo_tag as catalogue", "catalogue.memo_id", "memo.id")
            .select("catalogue.id as id")
            .orderBy("catalogue.id"),
        ),
      ),
      ids(
        await run(
          query
            .with("other", (q) => q.selectFrom("catalogue").select("id"))
            .selectFrom("catalogue")
            .leftJoin("memo_tag as other", (on) => on.on("other.id", "=", "t2"))
            .select(["catalogue.id as id", "other.id as tag"])
            .where("other.id", "is", null),
        ),
      ),
    ],
    wanted: [["t1"], ["p1"]],
  },
  {
    name: "a query inside a query, and each side of a union, are filtered under any name",
    run: async ({ database: { query, run } }) => [
      ids(
        await run(
          query
            .selectFrom((eb) =>
              eb.selectFrom("memo as catalogue").select("catalogue.id as id").as("mine"),
            )
            .select("mine.id as id")
            .orderBy("mine.id"),
        ),
      ),
      ids(
        await run(
          query
            .selectFrom("memo as catalogue")
            .select("catalogue.id as id")
            .union(query.selectFrom("memo_tag as catalogue").select("catalogue.id as id"))
            .orderBy("id"),
        ),
      ),
    ],
    wanted: [["n1"], ["n1", "t1"]],
  },
  {
    name: "the table an update reads from is filtered under any name",
    run: async ({ database: { query, run }, memos }) => {
      await run(
        query
          .updateTable("memo")
          .from("memo_tag as catalogue")
          .set({ text: "x" })
          .where("catalogue.id", "=", "t2"),
      );
      return texts(await memos());
    },
    wanted: ["n1:one", "n2:two"],
  },
  {
    name: "the table a removal uses is filtered under any name",
    only: "Postgres",
    run: async ({ database: { query, run }, memos }) => {
      await run(
        query.deleteFrom("memo").using("memo_tag as catalogue").where("catalogue.id", "=", "t2"),
      );
      return texts(await memos());
    },
    wanted: ["n1:one", "n2:two"],
  },
  {
    name: "a common table expression reads the table of its own name through the filter",
    // SQLite calls this a circle and refuses it, whatever the filter does.
    only: "Postgres",
    run: async ({ database: { query, run } }) =>
      ids(
        await run(
          query
            .with("memo", (q) => q.selectFrom("memo").select("id"))
            .selectFrom("memo")
            .select("id")
            .orderBy("id"),
        ),
      ),
    wanted: ["n1"],
  },
  {
    name: "a common table expression inside another one is filtered where it reads the table",
    run: async ({ database: { query, run } }) =>
      ids(
        await run(
          query
            .with("outside", (q) =>
              q
                .with("catalogue", (inner) =>
                  inner.selectFrom("memo as catalogue").select("catalogue.id as id"),
                )
                .selectFrom("catalogue")
                .select("id"),
            )
            .selectFrom("outside")
            .select("id")
            .orderBy("id"),
        ),
      ),
    wanted: ["n1"],
  },
  {
    name: "a recursive one is filtered at each table it reads, and not where it reads itself",
    run: async ({ database: { query, run } }) =>
      ids(
        await run(
          // Not one of the methods the types of the client carry, and there all the same.
          (query as Kysely<FilterTables>)
            .withRecursive("every", (q) =>
              q
                .selectFrom("memo as catalogue")
                .select("catalogue.id as id")
                .union(
                  q
                    .selectFrom("memo_tag as catalogue")
                    .innerJoin("every", "every.id", "catalogue.memo_id")
                    .select("catalogue.id as id"),
                ),
            )
            .selectFrom("every")
            .select("id")
            .orderBy("id"),
        ),
      ),
    wanted: ["n1", "t1"],
  },
  {
    name: "an expression that reads itself, with no word for it, is filtered where it reads a table",
    // Postgres reads the name as a table there, and there is none.
    only: "D1",
    run: async ({ database: { query, run } }) =>
      ids(
        await run(
          query
            .with("every", (q) =>
              q
                .selectFrom("memo")
                .select("memo.id as id")
                .unionAll(
                  q
                    .selectFrom("memo_tag")
                    // The types know the name only with the word.
                    .innerJoin("every" as "memo", "every.id" as "memo.id", "memo_tag.memo_id")
                    .select("memo_tag.id as id"),
                ),
            )
            .selectFrom("every")
            .select("id")
            .orderBy("id"),
        ),
      ),
    wanted: ["n1", "t1"],
  },
  {
    name: "an expression that reads the one after it is not filtered there",
    only: "D1",
    run: async ({ database: { query, run } }) =>
      ids(
        await run(
          query
            .with("first", (q) => q.selectFrom("memo_tag").select("id"))
            .with("memo_tag", (q) => q.selectFrom("memo").select("id"))
            .selectFrom("first")
            .select("id"),
        ),
      ),
    wanted: ["n1"],
  },
  {
    name: "a common table expression is read under another name, and is not filtered again",
    run: async ({ database: { query, run } }) =>
      ids(
        await run(
          query
            .with("mine", (q) => q.selectFrom("memo").select("id"))
            .selectFrom("mine as m")
            .select("m.id as id"),
        ),
      ),
    wanted: ["n1"],
  },
  {
    name: "a right join answers no row of another customer",
    run: async ({ database: { query, run } }) =>
      ids(
        await run(
          query
            .selectFrom("catalogue as c")
            .rightJoin("memo as m", "m.id", "c.id")
            .select("m.id as id")
            .orderBy("m.id"),
        ),
      ),
    wanted: ["n1"],
  },
  {
    name: "a full join answers no row of another customer, and keeps both sides",
    run: async ({ database: { query, run } }) =>
      pairs(
        await run(
          query
            .selectFrom("catalogue as c")
            .fullJoin("memo as m", "m.id", "c.id")
            .select(["c.id as left", "m.id as right"]),
        ),
      ),
    wanted: ["-/n1", "p1/-"],
  },
  {
    name: "a table on the left of a right or of a full join is filtered, and the right side stays",
    run: async ({ database: { query, run } }) => [
      pairs(
        await run(
          query
            .selectFrom("memo as m")
            .rightJoin("catalogue as c", "c.id", "m.id")
            .select(["m.id as left", "c.id as right"]),
        ),
      ),
      pairs(
        await run(
          query
            .selectFrom("memo as m")
            .fullJoin("catalogue as c", "c.id", "m.id")
            .select(["m.id as left", "c.id as right"]),
        ),
      ),
    ],
    wanted: [["-/p1"], ["-/p1", "n1/-"]],
  },
  {
    name: "one join after another is filtered at each of them",
    run: async ({ database: { query, run } }) => [
      pairs(
        await run(
          query
            .selectFrom("catalogue as c")
            .leftJoin("memo_tag as t", (on) => on.on("t.id", "in", ["t1", "t2"]))
            .rightJoin("memo as m", "m.id", "t.memo_id")
            .select(["t.id as left", "m.id as right"]),
        ),
      ),
      pairs(
        await run(
          query
            .selectFrom("catalogue as c")
            .rightJoin("memo as m", "m.id", "c.id")
            .rightJoin("memo_tag as t", (on) => on.onRef("t.id", "=", "m.id"))
            .select(["m.id as left", "t.id as right"]),
        ),
      ),
      pairs(
        await run(
          query
            .selectFrom("memo as m")
            .innerJoin("memo_tag as t", "t.memo_id", "m.id")
            .fullJoin("catalogue as c", "c.id", "t.id")
            .select(["t.id as left", "c.id as right"]),
        ),
      ),
    ],
    wanted: [["t1/n1"], ["-/t1"], ["-/p1", "t1/-"]],
  },
  {
    name: "a cross join answers no row of another customer",
    run: async ({ database: { query, run } }) =>
      pairs(
        await run(
          query
            .selectFrom("catalogue as c")
            .crossJoin("memo as m")
            .select(["c.id as left", "m.id as right"]),
        ),
      ),
    wanted: ["p1/n1"],
  },
  {
    name: "a right join beside an update reaches no row through another customer",
    run: async ({ database: { query, run }, memos }) => {
      await run(
        query
          .updateTable("memo")
          .from("catalogue as c")
          .rightJoin("memo_tag as t", "t.id", "c.id")
          .set({ text: "x" })
          .whereRef("t.memo_id", "=", "memo.id")
          .where("t.id", "=", "t2"),
      );
      return texts(await memos());
    },
    wanted: ["n1:one", "n2:two"],
  },
  {
    name: "a right join beside a removal reaches no row through another customer",
    only: "Postgres",
    run: async ({ database: { query, run }, memos }) => {
      await run(
        query
          .deleteFrom("memo")
          .using("catalogue as c")
          .rightJoin("memo_tag as t", "t.id", "c.id")
          .whereRef("t.memo_id", "=", "memo.id")
          .where("t.id", "=", "t2"),
      );
      return texts(await memos());
    },
    wanted: ["n1:one", "n2:two"],
  },
];
