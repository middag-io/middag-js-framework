/**
 * The D1 client against a real D1, in the Workers runtime. What is proved here is what only
 * the database can answer: that a `batch()` is undone whole, that the guard of `expectRows`
 * compares its own change, and that what the database says about a row never reaches the
 * message of the error.
 *
 * The tests with a binding of our own, which need no database, are in `d1.test.ts`.
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, test } from "vitest";
import { isAppError } from "@middag-io/framework";
import type { AppError } from "@middag-io/framework";
import type { Generated } from "@middag-io/framework-sql";
import type { Kysely } from "kysely";
import { openD1 } from "../src/d1.js";
import { everyCustomer } from "./support/anybody.js";
import type { D1Binding, D1Prepared } from "../src/d1.js";
import type { Database } from "../src/client.js";
import type { HealthCheck } from "@middag-io/framework";

interface Tables {
  orders: { id: Generated<number>; amount: number; tag: string | null; customer: string };
  lines: { id: Generated<number>; orderid: number };
}

// `vitest.config.ts` gives the tests a D1 of their own, under the name `D1`.
const d1 = (env as unknown as { D1: D1Database }).D1;

/**
 * The binding of the runtime, as this package declares it. No cast: the shape `src/d1.ts`
 * writes down has to fit the real `D1Database`, and this line is where that is proved with
 * the object the runtime hands over, and not only with a type.
 */
const binding: D1Binding = d1;

function opened(
  database: D1Binding = binding,
  timeoutMs = 2000,
): {
  database: Database<Tables>;
  health: readonly HealthCheck[];
} {
  const store = openD1<Tables>({ database, timeoutMs });
  return { database: everyCustomer(store), health: store.health };
}

beforeEach(async () => {
  await d1.exec("drop table if exists lines");
  await d1.exec("drop table if exists orders");
  await d1.exec(
    "create table orders (id integer primary key, amount integer not null, tag text unique, customer text not null check (customer <> ''))",
  );
  await d1.exec(
    "create table lines (id integer primary key, orderid integer not null references orders(id))",
  );
  await d1.exec(
    "insert into orders (id, amount, tag, customer) values (1, 10, 'a', 'c1'), (2, 20, 'b', 'c1'), (3, 30, 'c', 'c2')",
  );
});

/** What the table holds now, as the tests read it: whole, and in one order. */
async function orders(): Promise<{ id: number; amount: number }[]> {
  const answer = await d1.prepare("select id, amount from orders order by id").all();
  return answer.results as { id: number; amount: number }[];
}

const UNTOUCHED = [
  { id: 1, amount: 10 },
  { id: 2, amount: 20 },
  { id: 3, amount: 30 },
];

/** The error of a promise that has to fail, as an `AppError` and never as anything else. */
async function refused(work: Promise<unknown>): Promise<AppError> {
  try {
    await work;
  } catch (error) {
    expect(isAppError(error)).toBe(true);
    return error as AppError;
  }
  throw new Error("The work was expected to fail, and it did not.");
}

test("a guard that counts right lets the batch through", async () => {
  const { database } = opened();
  await database.atomic([
    database.expectRows(
      database.query.updateTable("orders").set({ amount: 11 }).where("id", "=", 1),
      1,
    ),
    database.expectRows(
      database.query.updateTable("orders").set({ amount: 22 }).where("id", "=", 2),
      1,
    ),
  ]);

  expect(await orders()).toEqual([
    { id: 1, amount: 11 },
    { id: 2, amount: 22 },
    { id: 3, amount: 30 },
  ]);
});

for (const [rows, where] of [
  ["zero rows", 99],
  ["two rows", 1],
] as const) {
  for (const [place, at] of [
    ["first", 0],
    ["in the middle", 1],
    ["last", 2],
  ] as const) {
    test(`a guard that counts wrong, ${rows} and ${place}, undoes the whole batch`, async () => {
      const { database } = opened();
      // `where > 99` changes nothing and `where > 1` changes two rows; the step asks for one.
      const wrong = database.expectRows(
        database.query.updateTable("orders").set({ amount: 99 }).where("id", ">", where),
        1,
        "step_wrong",
      );
      const right = [
        database.expectRows(
          database.query.updateTable("orders").set({ amount: 11 }).where("id", "=", 1),
          1,
          "step_one",
        ),
        database.expectRows(
          database.query.updateTable("orders").set({ amount: 22 }).where("id", "=", 2),
          1,
          "step_two",
        ),
      ];
      const steps = [...right];
      steps.splice(at, 0, wrong);

      const error = await refused(database.atomic(steps));

      expect(error.kind).toBe("conflict");
      expect(error.code).toBe("step_wrong");
      expect(await orders()).toEqual(UNTOUCHED);
    });
  }
}

test("each guard of one batch counts its own change, and not the one before it", async () => {
  const { database } = opened();
  // Two rows, then one. Were the second guard reading the change of the first step, the
  // count it saw would be two, and this batch would be undone instead of landing.
  await database.atomic([
    database.expectRows(
      database.query.updateTable("orders").set({ amount: 5 }).where("id", ">", 1),
      2,
      "step_two_rows",
    ),
    database.expectRows(
      database.query.updateTable("orders").set({ amount: 6 }).where("id", "=", 1),
      1,
      "step_one_row",
    ),
  ]);

  expect(await orders()).toEqual([
    { id: 1, amount: 6 },
    { id: 2, amount: 5 },
    { id: 3, amount: 5 },
  ]);
});

test("and the second guard is the one that fails when it is the second that counts wrong", async () => {
  const { database } = opened();
  const error = await refused(
    database.atomic([
      database.expectRows(
        database.query.updateTable("orders").set({ amount: 5 }).where("id", ">", 1),
        2,
        "step_two_rows",
      ),
      database.expectRows(
        database.query.updateTable("orders").set({ amount: 6 }).where("id", "=", 1),
        2,
        "step_one_row",
      ),
    ]),
  );

  expect(error.code).toBe("step_one_row");
  expect(await orders()).toEqual(UNTOUCHED);
});

test("a step with no code of its own fails as rows_unexpected", async () => {
  const { database } = opened();
  const error = await refused(
    database.atomic([
      database.expectRows(
        database.query.updateTable("orders").set({ amount: 1 }).where("id", "=", 99),
        1,
      ),
    ]),
  );

  expect(error.kind).toBe("conflict");
  expect(error.code).toBe("rows_unexpected");
  expect(await orders()).toEqual(UNTOUCHED);
});

test("a plain query of the list goes in the batch, and is undone with it", async () => {
  const { database } = opened();
  const error = await refused(
    database.atomic([
      database.query.insertInto("orders").values({ id: 4, amount: 40, tag: "d", customer: "c1" }),
      database.expectRows(
        database.query.updateTable("orders").set({ amount: 1 }).where("id", "=", 99),
        1,
        "step_gone",
      ),
    ]),
  );

  expect(error.code).toBe("step_gone");
  expect(await orders()).toEqual(UNTOUCHED);
});

test("a unique index is a conflict, and says nothing of the table", async () => {
  const { database } = opened();
  const error = await refused(
    database.atomic([
      database.query
        .insertInto("orders")
        .values({ id: 4, amount: 40, tag: "a", customer: "secret-customer" }),
    ]),
  );

  expect(error.kind).toBe("conflict");
  expect(error.code).toBe("row_exists");
  expect(error.message).not.toMatch(/orders|tag|secret-customer|UNIQUE/);
  // What the database said is kept where the log reads it, and nowhere else.
  expect(String((error.cause as Error).message)).toContain("UNIQUE constraint failed");
  expect(JSON.stringify(error.toJSON())).not.toContain("UNIQUE");
  expect(await orders()).toEqual(UNTOUCHED);
});

test("a row that points nowhere is a conflict of its own", async () => {
  const { database } = opened();
  const error = await refused(
    database.atomic([database.query.insertInto("lines").values({ id: 1, orderid: 99 })]),
  );

  expect(error.kind).toBe("conflict");
  expect(error.code).toBe("row_reference");
  expect(error.message).not.toMatch(/lines|orderid|FOREIGN/);
});

test("a column that may not be empty, and a check that refuses, are the row being invalid", async () => {
  const { database } = opened();

  const missing = await refused(
    database.atomic([
      database.query
        .insertInto("orders")
        .values({ id: 5, amount: null as unknown as number, tag: "e", customer: "c1" }),
    ]),
  );
  expect(missing.kind).toBe("invalid");
  expect(missing.code).toBe("row_invalid");

  const refusedByCheck = await refused(
    database.atomic([
      database.query.insertInto("orders").values({ id: 6, amount: 60, tag: "f", customer: "" }),
    ]),
  );
  expect(refusedByCheck.kind).toBe("invalid");
  expect(refusedByCheck.code).toBe("row_invalid");
  expect(refusedByCheck.message).not.toMatch(/orders|customer|CHECK/);
});

test("run reads rows, and writes with no rows to read", async () => {
  const { database } = opened();

  const read = await database.run(
    database.query.selectFrom("orders").select(["id", "amount"]).where("id", "=", 2),
  );
  expect(read).toEqual([{ id: 2, amount: 20 }]);

  const written = await database.run(
    database.query.insertInto("orders").values({ id: 7, amount: 70, tag: "g", customer: "c3" }),
  );
  expect(written).toEqual([]);
  expect((await orders()).length).toBe(4);
});

// Every builder Kysely hands back carries an `execute()` of its own. Wired to a driver
// that runs, it runs — outside `run()` and `atomic()`, so outside the undoing of a batch
// and, from #15, outside the filter by customer, which on D1 is the only barrier there is.
// Measured against this client before the door was shut: `selectAll().execute()` read two
// rows, and an `updateTable(...).executeTakeFirst()` wrote two.
test("a query run by execute() is refused, and says what to write instead", async () => {
  const { database } = opened();

  const error = await refused(database.query.selectFrom("orders").selectAll().execute());

  expect(error.kind).toBe("internal");
  expect(error.code).toBe("query_not_run_here");
  expect(error.message).toContain("run()");
});

test("and nothing of a write by execute() reached the database", async () => {
  const { database } = opened();

  await refused(
    database.query
      .insertInto("orders")
      .values({ id: 9, amount: 90, tag: "i", customer: "c9" })
      .execute(),
  );

  expect(await orders()).toEqual(UNTOUCHED);
});

test("a project that casts its way back to the whole Kysely still runs nothing", async () => {
  // `database.query` is a `Pick`, which is a type and not a lock. Somebody will cast. The
  // door is shut under the types and not by them, so the cast buys nothing.
  const { database } = opened();
  const whole = database.query as Kysely<Tables>;

  const error = await refused(whole.introspection.getTables());

  expect(error.code).toBe("query_not_run_here");
});

test("but the same query compiles, and run() sends it", async () => {
  const { database } = opened();

  const read = await database.run(
    database.query.selectFrom("orders").select(["id", "amount"]).orderBy("id"),
  );

  expect(read).toEqual(UNTOUCHED);
});

test("the check of health asks the database and passes", async () => {
  const { health } = opened();
  expect(health.map((one) => one.name)).toEqual(["database"]);
  expect(await health[0]?.run(AbortSignal.timeout(2000))).toBe("passed");
});

test("the step of one client is unknown to another", async () => {
  const mine = opened().database;
  const yours = opened().database;
  const step = mine.expectRows(
    mine.query.updateTable("orders").set({ amount: 2 }).where("id", "=", 1),
    1,
  );

  const error = await refused(yours.atomic([step]));

  expect(error.kind).toBe("internal");
  expect(error.code).toBe("statement_unknown");
  expect(await orders()).toEqual(UNTOUCHED);
});

/** The real binding, with the answer held back so that the limit of time arrives first. */
function slowed(real: D1Binding, delayMs: number): D1Binding {
  const underneath = new WeakMap<D1Prepared, D1Prepared>();
  const later = async <T>(work: Promise<T>): Promise<T> => {
    const answer = await work;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return answer;
  };
  const held = (statement: D1Prepared): D1Prepared => {
    const slow: D1Prepared = {
      bind: (...values: unknown[]) => held(statement.bind(...values)),
      all: () => later(statement.all()),
    };
    underneath.set(slow, statement);
    return slow;
  };
  return {
    prepare: (query: string) => held(real.prepare(query)),
    batch: (statements: D1Prepared[]) =>
      later(real.batch(statements.map((one) => underneath.get(one) ?? one))),
  };
}

test("a write that passes the limit ends as an outcome nobody knows, and goes on", async () => {
  const { database } = opened(slowed(binding, 200), 20);

  const error = await refused(
    database.atomic([
      database.expectRows(
        database.query.updateTable("orders").set({ amount: 42 }).where("id", "=", 1),
        1,
      ),
    ]),
  );

  expect(error.kind).toBe("outcome_unknown");
  expect(error.code).toBe("write_outcome_unknown");

  // The limit ended the waiting and not the query: the write is there afterwards. That is
  // the whole reason the answer is `outcome_unknown` and not `dependency_failed`.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(await orders()).toEqual([
    { id: 1, amount: 42 },
    { id: 2, amount: 20 },
    { id: 3, amount: 30 },
  ]);
});

test("a read that passes the limit is the database failing, and says so", async () => {
  const { database } = opened(slowed(binding, 200), 20);

  const error = await refused(
    database.run(database.query.selectFrom("orders").select("id").where("id", "=", 1)),
  );

  expect(error.kind).toBe("dependency_failed");
  expect(error.code).toBe("database_timeout");
});
