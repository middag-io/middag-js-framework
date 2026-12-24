/**
 * The suite of the filter by customer, as code this package publishes.
 *
 * It is given a store and the tables it needs, and it answers what it saw. It imports no
 * test runner: `packages/framework-sql/test` calls it and turns each answer into a test,
 * and the Worker of `middag-io/middag-js-framework#27` calls the same function and answers
 * with what it got. One expression, run in both places.
 *
 * Nothing here throws to say that something did not hold. A suite that stopped at the
 * first failure would leave the next twenty cases unknown rather than passing, and in a
 * list of fifty the two read the same.
 */
import type { Context } from "@middag-io/framework";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { ColumnType } from "kysely";
import type { Customers, Database, Store } from "./client.js";
import { customersOf } from "./customers.js";
import { checked, looking } from "./testing.js";
import type { Checked, Seen, Suite } from "./testing.js";

/**
 * The column as a project declares it: read like any other, given on an insert or left to
 * the filter, and `never` on an update — which is the type saying what the client refuses
 * at run time, for the project that writes its update another way.
 */
export type CustomerRef = ColumnType<string, string | undefined, never>;

/** The tables this suite works on. Two belong to a customer, one belongs to nobody. */
export interface FilterTables {
  memo: { id: string; customer_ref: CustomerRef; text: string };
  memo_tag: { id: string; customer_ref: CustomerRef; memo_id: string };
  catalogue: { id: string; name: string };
}

/** The table of nobody's, which the filter leaves alone. */
export const WITHOUT_CUSTOMER: readonly string[] = ["catalogue"];

/** One row of `memo`, as the database holds it and with no filter of ours. */
export interface MemoRow {
  readonly id: string;
  readonly customer_ref: string;
  readonly text: string;
}

/** What the suite has to be given before it can look at anything. */
export interface FilterNeeds {
  /** `Postgres` or `D1`: it goes into the name of every case. */
  readonly named: string;
  /** A store over the tables below, with `catalogue` in `withoutCustomer`. */
  store(): Promise<Store<FilterTables, Database<FilterTables>>>;
  /** Puts the tables back: `n1`/`t1` of `a`, `n2`/`t2` of `b`, one row of `catalogue`. */
  reset(): Promise<void>;
  /** Every row of `memo`, by `id`, read without this package. */
  memos(): Promise<readonly MemoRow[]>;
  /** A context of that customer, or of none, with a log this `needs` can read back. */
  context(customerRef: string | null): Context;
  /** The last line that context's log took. */
  lastLine(context: Context): Record<string, unknown> | undefined;
  /** Whether the database has an open transaction. D1 has none, and those cases are not run. */
  readonly transactions: boolean;
}

/** What a case looked at, and what it wanted. */
async function sees(
  name: string,
  at: () => Promise<{ saw: unknown; wanted: unknown }>,
): Promise<Checked> {
  return looking(name, async () => {
    const { saw, wanted } = await at();
    const here = JSON.stringify(saw);
    const there = JSON.stringify(wanted);
    if (here !== there) throw new Error(`saw ${here}, wanted ${there}`);
    return `saw ${here}`;
  });
}

/** A case that holds when the work is refused with that code, and the tables are untouched. */
async function refuses(name: string, code: string, at: () => Promise<unknown>): Promise<Checked> {
  try {
    await at();
  } catch (error) {
    const said = (error as { code?: unknown }).code;
    return checked(
      name,
      said === code,
      said === code ? `refused with ${code}` : `refused with ${String(said)}, wanted ${code}`,
    );
  }
  return checked(name, false, `it answered where it had to refuse with ${code}`);
}

/** The ids of what a query answered. */
function ids(rows: readonly { id: string }[]): string[] {
  return rows.map((row) => row.id);
}

/** Each way of reading or writing, and what it answers with the filter and without it. */
interface Form {
  readonly named: string;
  run(database: Database<FilterTables>, needs: FilterNeeds): Promise<unknown>;
  /** Bound to `a`, with the filter in the query. */
  readonly filtered: unknown;
  /** The same thing with the filter left out, where nothing else stands in the way. */
  readonly loose: unknown;
}

const FORMS: readonly Form[] = [
  {
    named: "select",
    run: async (database) =>
      ids(await database.run(database.query.selectFrom("memo").select("id").orderBy("id"))),
    filtered: ["n1"],
    loose: ["n1", "n2"],
  },
  {
    named: "select with or",
    run: async (database) =>
      ids(
        await database.run(
          database.query
            .selectFrom("memo")
            .select("id")
            .where((eb) => eb.or([eb("text", "=", "one"), eb("text", "=", "two")]))
            .orderBy("id"),
        ),
      ),
    filtered: ["n1"],
    loose: ["n1", "n2"],
  },
  {
    named: "a table under another name",
    run: async (database) =>
      ids(
        await database.run(
          database.query.selectFrom("memo as n").select("n.id as id").orderBy("n.id"),
        ),
      ),
    filtered: ["n1"],
    loose: ["n1", "n2"],
  },
  {
    named: "join",
    run: async (database) =>
      ids(
        await database.run(
          database.query
            .selectFrom("memo")
            .innerJoin("memo_tag", "memo_tag.memo_id", "memo.id")
            .select("memo_tag.id as id")
            .orderBy("memo_tag.id"),
        ),
      ),
    filtered: ["t1"],
    loose: ["t1", "t2"],
  },
  {
    named: "left join",
    run: async (database) =>
      (
        await database.run(
          database.query
            .selectFrom("memo")
            .leftJoin("memo_tag", "memo_tag.memo_id", "memo.id")
            .select(["memo.id as id", "memo_tag.id as tag_id"])
            .orderBy("memo.id"),
        )
      ).map((row) => `${row.id}/${String(row.tag_id)}`),
    filtered: ["n1/t1"],
    loose: ["n1/t1", "n2/t2"],
  },
  {
    named: "a query inside a query",
    run: async (database) =>
      ids(
        await database.run(
          database.query
            .selectFrom("memo")
            .select("id")
            .where("id", "in", (eb) => eb.selectFrom("memo_tag").select("memo_tag.memo_id"))
            .orderBy("id"),
        ),
      ),
    filtered: ["n1"],
    loose: ["n1", "n2"],
  },
  {
    named: "a common table expression",
    run: async (database) =>
      ids(
        await database.run(
          database.query
            .with("mine", (q) => q.selectFrom("memo").select(["id", "text"]))
            .selectFrom("mine")
            .select("id")
            .orderBy("id"),
        ),
      ),
    filtered: ["n1"],
    loose: ["n1", "n2"],
  },
  {
    named: "union",
    run: async (database) =>
      ids(
        await database.run(
          database.query
            .selectFrom("memo")
            .select("id")
            .union(database.query.selectFrom("memo_tag").select("memo_id as id"))
            .orderBy("id"),
        ),
      ),
    filtered: ["n1"],
    loose: ["n1", "n2"],
  },
  {
    named: "update",
    run: async (database, needs) => {
      await database.run(database.query.updateTable("memo").set({ text: "changed" }));
      return (await needs.memos()).map((row) => `${row.id}:${row.text}`);
    },
    filtered: ["n1:changed", "n2:two"],
    loose: ["n1:changed", "n2:changed"],
  },
  {
    named: "delete",
    run: async (database, needs) => {
      await database.run(database.query.deleteFrom("memo"));
      return ids(await needs.memos());
    },
    filtered: ["n2"],
    loose: [],
  },
];

/**
 * The same store with the filter left out of it.
 *
 * Two callers need this and neither can be given a way of turning the filter off at the
 * door. The tests of this repository run every form through it, and a form that answers
 * the same either way was never testing the filter at all. And
 * `middag-io/middag-js-framework#17` runs the whole suite through it: there the rows have
 * to stay hidden anyway, because the policies of the database refuse them, which is the
 * one claim the filter cannot make for itself.
 */
export function withoutTheFilter<Tables>(
  store: Store<Tables, Database<Tables>>,
  context: Context,
  withoutCustomer: readonly string[] = WITHOUT_CUSTOMER,
): Customers<Tables, Database<Tables>> {
  const open = store.customers.across(context, "a store with the filter taken out of it");
  return customersOf<Tables, Database<Tables>>(() => open, open.query as Kysely<Tables>, {
    withoutCustomer,
    filtering: false,
  });
}

/**
 * The filter by customer, on whichever database the `needs` opens.
 *
 * Every case puts the tables back first, so one that writes cannot decide what the next
 * one sees.
 */
export const theFilterByCustomer: Suite<FilterNeeds> = async (
  needs: FilterNeeds,
): Promise<Seen> => {
  const seen: Checked[] = [];
  const say = (what: string): string => `${what}, on ${needs.named}`;

  const forOne = async (): Promise<Database<FilterTables>> => {
    const store = await needs.store();
    return store.customers.for(needs.context("a"));
  };

  for (const form of FORMS) {
    await needs.reset();
    seen.push(
      await sees(say(`${form.named}: no row of another customer`), async () => ({
        saw: await form.run(await forOne(), needs),
        wanted: form.filtered,
      })),
    );
  }

  await needs.reset();
  seen.push(
    await sees(say("a table of no customer is not filtered"), async () => {
      const database = await forOne();
      return {
        saw: ids(await database.run(database.query.selectFrom("catalogue").select("id"))),
        wanted: ["p1"],
      };
    }),
  );

  await needs.reset();
  seen.push(
    await sees(say("a table of no customer is written to as it is"), async () => {
      const database = await forOne();
      await database.run(
        database.query.insertInto("catalogue").values({ id: "p2", name: "another plan" }),
      );
      return {
        saw: ids(
          await database.run(database.query.selectFrom("catalogue").select("id").orderBy("id")),
        ),
        wanted: ["p1", "p2"],
      };
    }),
  );

  await needs.reset();
  seen.push(
    await sees(say("a query read from a query of its own is left to filter itself"), async () => {
      const database = await forOne();
      return {
        saw: ids(
          await database.run(
            database.query
              .selectFrom((eb) => eb.selectFrom("memo").select(["id", "text"]).as("mine"))
              .select("mine.id as id")
              .orderBy("mine.id"),
          ),
        ),
        wanted: ["n1"],
      };
    }),
  );

  await needs.reset();
  seen.push(
    await sees(say("a join with a table of no customer is left alone"), async () => {
      const database = await forOne();
      const joined = database.query
        .selectFrom("memo")
        .innerJoin("catalogue", "catalogue.id", "memo.id")
        .select("memo.id as id");
      const written = joined.compile().sql;
      return {
        saw: [written.includes('"memo"."customer_ref"'), written.includes("catalogue")].join("/"),
        wanted: [true, true].join("/"),
      };
    }),
  );

  await needs.reset();
  seen.push(
    await sees(
      say("a query built from this client and used inside another is not filtered twice"),
      async () => {
        const database = await forOne();
        // `toOperationNode()` of Kysely runs the plugins, so what is handed over is already
        // filtered. Said twice it reads the same rows; written twice it is a query nobody
        // wants to read, so the counting is of the SQL and not of the rows.
        const mine = database.query
          .selectFrom("memo")
          .innerJoin("memo_tag", "memo_tag.memo_id", "memo.id")
          .select("memo.id as id")
          .where("memo.text", "=", "one");
        const compiled = database.query
          .with("mine", () => mine)
          .selectFrom("mine")
          .select("id");
        const united = database.query
          .selectFrom("memo")
          .select("id")
          .union(database.query.selectFrom("memo_tag").select("memo_id as id"));
        return {
          saw: [
            ids(await database.run(compiled)),
            compiled.compile().sql.match(/customer_ref/g)?.length,
            united.compile().sql.match(/customer_ref/g)?.length,
          ],
          wanted: [["n1"], 2, 2],
        };
      },
    ),
  );

  seen.push(...(await writes(needs, say, forOne)));
  seen.push(...(await plainSql(say, forOne)));
  seen.push(...(await everyCustomer(needs, say)));
  seen.push(...(await transactions(needs, say)));

  return seen;
};

/** What a write may say about the customer, and what it may not. */
async function writes(
  needs: FilterNeeds,
  say: (what: string) => string,
  forOne: () => Promise<Database<FilterTables>>,
): Promise<Seen> {
  const seen: Checked[] = [];

  await needs.reset();
  seen.push(
    await sees(say("an insert with no customer has it filled in"), async () => {
      const database = await forOne();
      await database.run(database.query.insertInto("memo").values({ id: "n3", text: "three" }));
      return {
        saw: (await needs.memos()).map((row) => `${row.id}:${row.customer_ref}`),
        wanted: ["n1:a", "n2:b", "n3:a"],
      };
    }),
  );

  await needs.reset();
  seen.push(
    await sees(say("an insert with its own customer is taken as it is"), async () => {
      const database = await forOne();
      await database.run(
        database.query.insertInto("memo").values({ id: "n3", customer_ref: "a", text: "three" }),
      );
      return { saw: ids(await needs.memos()), wanted: ["n1", "n2", "n3"] };
    }),
  );

  await needs.reset();
  seen.push(
    await sees(say("an insert whose values are expressions is read the same way"), async () => {
      const database = await forOne();
      await database.run(
        database.query.insertInto("memo").values({ id: "n3", text: (eb) => eb.val("three") }),
      );
      return {
        saw: (await needs.memos()).map((row) => `${row.id}:${row.customer_ref}`),
        wanted: ["n1:a", "n2:b", "n3:a"],
      };
    }),
  );

  const mismatched = [
    { why: "another customer", rows: [{ id: "n3", customer_ref: "b", text: "three" }] },
    {
      why: "another customer among its own",
      rows: [
        { id: "n3", customer_ref: "a", text: "three" },
        { id: "n4", customer_ref: "b", text: "four" },
      ],
    },
    {
      why: "no customer at all, beside one that has it",
      rows: [
        { id: "n3", customer_ref: "a", text: "three" },
        { id: "n4", customer_ref: null as unknown as string, text: "four" },
      ],
    },
    {
      why: "another customer, written as an expression",
      rows: [{ id: "n3", customer_ref: "b", text: "three" }],
    },
  ];

  for (const { why, rows } of mismatched) {
    await needs.reset();
    const database = await forOne();
    seen.push(
      await refuses(
        say(`an insert with ${why} is refused before the database`),
        "customer_mismatch",
        async () => database.run(database.query.insertInto("memo").values(rows)),
      ),
    );
    seen.push(
      await sees(say(`and nothing of that insert reached the database (${why})`), async () => ({
        saw: ids(await needs.memos()),
        wanted: ["n1", "n2"],
      })),
    );
  }

  await needs.reset();
  seen.push(
    await refuses(
      say("an insert whose customer is itself a query is refused"),
      "customer_mismatch",
      async () => {
        const database = await forOne();
        return database.run(
          database.query.insertInto("memo").values({
            id: "n3",
            text: "three",
            customer_ref: (eb) => eb.selectFrom("memo").select("customer_ref").limit(1),
          }),
        );
      },
    ),
  );

  await needs.reset();
  seen.push(
    await sees(say("an insert of expressions that names its own customer is taken"), async () => {
      const database = await forOne();
      await database.run(
        database.query
          .insertInto("memo")
          .values({ id: "n3", customer_ref: "a", text: (eb) => eb.val("three") }),
      );
      return { saw: ids(await needs.memos()), wanted: ["n1", "n2", "n3"] };
    }),
  );

  await needs.reset();
  seen.push(
    await refuses(
      say("an insert that replaces whatever is there is refused"),
      "insert_source_refused",
      async () => {
        const database = await forOne();
        // Which customer holds that key cannot be read before the database runs it, so
        // what this would write over is not something the filter can answer for.
        return database.run(
          database.query.insertInto("memo").orReplace().values({ id: "n2", text: "mine now" }),
        );
      },
    ),
  );

  await needs.reset();
  seen.push(
    await refuses(say("an insert from a query is refused"), "insert_source_refused", async () => {
      const database = await forOne();
      return database.run(
        database.query
          .insertInto("memo")
          .expression(database.query.selectFrom("memo").select(["id", "customer_ref", "text"])),
      );
    }),
  );

  await needs.reset();
  seen.push(
    await refuses(
      say("an insert of nothing but the defaults is refused"),
      "insert_source_refused",
      async () => {
        const database = await forOne();
        return database.run(database.query.insertInto("memo").defaultValues());
      },
    ),
  );

  await needs.reset();
  seen.push(
    await refuses(
      say("an update that moves a row to another customer is refused"),
      "customer_change_refused",
      async () => {
        const database = await forOne();
        // The type refuses this first: `customer_ref` is `never` to an update. What is
        // reached here is the guard underneath, for the project that writes it another way.
        return database.run(
          database.query
            .updateTable("memo")
            .set({ customer_ref: "b" } as unknown as { text: string }),
        );
      },
    ),
  );

  await needs.reset();
  seen.push(
    await refuses(
      say("and so is one hidden in an on conflict"),
      "customer_change_refused",
      async () => {
        const database = await forOne();
        return database.run(
          database.query
            .insertInto("memo")
            .values({ id: "n1", text: "again" })
            .onConflict((oc) =>
              oc.column("id").doUpdateSet({ customer_ref: "b" } as unknown as { text: string }),
            ),
        );
      },
    ),
  );

  for (const [why, what] of [
    ["do nothing", "doNothing"],
    ["do update", "doUpdate"],
  ] as const) {
    await needs.reset();
    seen.push(
      await sees(
        say(`on conflict ${why}, on a row of another customer, changes nothing and warns nobody`),
        async () => {
          const database = await forOne();
          await database.run(
            database.query
              .insertInto("memo")
              .values({ id: "n2", text: "mine now" })
              .onConflict((oc) =>
                what === "doNothing"
                  ? oc.column("id").doNothing()
                  : oc.column("id").doUpdateSet({ text: "mine now" }),
              ),
          );
          return {
            saw: (await needs.memos()).map((row) => `${row.id}:${row.text}`),
            wanted: ["n1:one", "n2:two"],
          };
        },
      ),
    );
  }

  return seen;
}

/** Plain SQL, which the filter cannot read and so does not let through. */
async function plainSql(
  say: (what: string) => string,
  forOne: () => Promise<Database<FilterTables>>,
): Promise<Seen> {
  const places: readonly {
    readonly why: string;
    run(database: Database<FilterTables>): Promise<unknown>;
  }[] = [
    {
      why: "in a where",
      run: async (database) =>
        database.run(
          database.query
            .selectFrom("memo")
            .select("id")
            .where(sql<boolean>`1 = 1`),
        ),
    },
    {
      why: "as a column",
      run: async (database) =>
        database.run(database.query.selectFrom("memo").select(sql<string>`'x'`.as("x"))),
    },
    {
      why: "in an order by",
      run: async (database) =>
        database.run(
          database.query
            .selectFrom("memo")
            .select("id")
            .orderBy(sql`id`),
        ),
    },
    {
      // `onTrue()` is written by Kysely as plain SQL. It is here because the refusal is
      // surprising from the outside, and a surprise is worth a case of its own.
      why: "as a join that is always true",
      run: async (database) =>
        database.run(
          database.query
            .selectFrom("memo")
            .innerJoin("catalogue", (join) => join.onTrue())
            .select("memo.id as id"),
        ),
    },
  ];

  const seen: Checked[] = [];
  for (const place of places) {
    const database = await forOne();
    seen.push(
      await refuses(say(`plain SQL ${place.why} is refused`), "raw_sql_refused", async () =>
        place.run(database),
      ),
    );
  }
  return seen;
}

/** Every customer at once, which is said out loud and written in the log. */
async function everyCustomer(needs: FilterNeeds, say: (what: string) => string): Promise<Seen> {
  const seen: Checked[] = [];

  await needs.reset();
  seen.push(
    await sees(say("across reads every customer, and takes plain SQL"), async () => {
      const store = await needs.store();
      const database = store.customers.across(needs.context(null), "the nightly list");
      return {
        saw: ids(
          await database.run(
            database.query
              .selectFrom("memo")
              .select("id")
              .where(sql<boolean>`1 = 1`)
              .orderBy("id"),
          ),
        ),
        wanted: ["n1", "n2"],
      };
    }),
  );

  seen.push(
    await refuses(say("across with no reason is refused"), "across_reason_missing", async () => {
      const store = await needs.store();
      return Promise.resolve(store.customers.across(needs.context(null), "   "));
    }),
  );

  seen.push(
    await sees(
      say("across writes one line, with the reason, the actor and the request"),
      async () => {
        const store = await needs.store();
        const context = needs.context(null);
        store.customers.across(context, "the nightly list");
        const line = needs.lastLine(context);
        return {
          saw: [line?.["event"], line?.["reason"], typeof line?.["actor"], line?.["requestId"]],
          wanted: ["database_across", "the nightly list", "string", line?.["requestId"]],
        };
      },
    ),
  );

  seen.push(
    await sees(
      say("across by nobody in particular says so, rather than inventing one"),
      async () => {
        const store = await needs.store();
        const context = needs.context(null);
        // A copy of the context, with nobody acting. The copy shares the log of the one it
        // was made from, which is where the line is read back.
        store.customers.across({ ...context, actor: null }, "the nightly list");
        return { saw: needs.lastLine(context)?.["actor"], wanted: null };
      },
    ),
  );

  seen.push(
    await refuses(
      say("a context with no customer cannot ask for the database of one"),
      "customer_required",
      async () => {
        const store = await needs.store();
        return Promise.resolve(store.customers.for(needs.context(null)));
      },
    ),
  );

  return seen;
}

/**
 * What a transaction of one customer is, where there are transactions at all.
 *
 * Where there are none these cases are not reported at all, and not reported as unanswered:
 * D1 having no open transaction is not something this suite failed to look at, it is in
 * the type of the client — `transaction()` is of `PostgresDatabase` — and a project that
 * calls it on D1 does not compile. `test/types/d1.ts` is where that is held.
 */
async function transactions(needs: FilterNeeds, say: (what: string) => string): Promise<Seen> {
  if (!needs.transactions) return [];

  const inside = async (): Promise<Database<FilterTables> & { transaction: unknown }> => {
    const store = await needs.store();
    return store.customers.for(needs.context("a")) as Database<FilterTables> & {
      transaction: unknown;
    };
  };
  type InTransaction = (work: (tx: Database<FilterTables>) => Promise<unknown>) => Promise<unknown>;

  const seen: Checked[] = [];

  await needs.reset();
  seen.push(
    await sees(say("a query built inside a transaction carries the filter too"), async () => {
      const database = await inside();
      // The client a transaction hands over has a query builder of its own. Left as it
      // came it is the one with no filter in it, and a query written in there would reach
      // every customer inside a transaction the project believed was bound to one.
      const read = await (database.transaction as InTransaction)(async (tx) =>
        ids(await tx.run(tx.query.selectFrom("memo").select("id").orderBy("id"))),
      );
      return { saw: read, wanted: ["n1"] };
    }),
  );

  await needs.reset();
  seen.push(
    await sees(say("and a write inside it has the customer filled in"), async () => {
      const database = await inside();
      await (database.transaction as InTransaction)(async (tx) =>
        tx.run(tx.query.insertInto("memo").values({ id: "n3", text: "three" })),
      );
      return {
        saw: (await needs.memos()).map((row) => `${row.id}:${row.customer_ref}`),
        wanted: ["n1:a", "n2:b", "n3:a"],
      };
    }),
  );

  return seen;
}
