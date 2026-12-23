/**
 * The D1 client where the answer of the database is given by a binding of the tests. What
 * is proved here is what no database would show on purpose: an answer that is lost, a
 * failure the client does not know, and a step that was refused before anything was sent.
 *
 * It runs in both runtimes, because the client names no API of the Workers runtime: the
 * binding is a shape, and these tests are what says so.
 */
import { expect, test } from "vitest";
import { isAppError } from "@middag-io/framework";
import type { AppError } from "@middag-io/framework";
import type { Generated } from "@middag-io/framework-sql";
import type { Kysely } from "kysely";
import { openD1 } from "../src/d1.js";
import type { D1Answer, D1Binding, D1Prepared } from "../src/d1.js";
import type { Statement } from "../src/client.js";

interface Tables {
  orders: { id: Generated<number>; amount: number };
}

/** What every statement of a binding of the tests is asked, and what it answers. */
interface Asked {
  readonly prepared: string[];
  readonly batches: number[];
}

function binding(
  answer: (sql: string) => Promise<D1Answer>,
  asked: Asked = { prepared: [], batches: [] },
): { database: D1Binding; asked: Asked } {
  const statement = (sql: string): D1Prepared => ({
    bind: () => statement(sql),
    all: () => answer(sql),
  });
  return {
    database: {
      prepare: (sql: string) => {
        asked.prepared.push(sql);
        return statement(sql);
      },
      batch: async (statements: D1Prepared[]) => {
        asked.batches.push(statements.length);
        const first = statements[0];
        return first === undefined ? [] : [await first.all()];
      },
    },
    asked,
  };
}

const EMPTY: D1Answer = { results: [], meta: {} };

/** A binding that answers nothing and complains about nothing. */
function quiet(): { database: D1Binding; asked: Asked } {
  return binding(() => Promise.resolve(EMPTY));
}

/** A binding that fails with the text of the database, whatever the query. */
function failing(said: string): D1Binding {
  return binding(() => Promise.reject(new Error(said))).database;
}

function opened(database: D1Binding, timeoutMs = 1000) {
  return openD1<Tables>({ database, timeoutMs });
}

async function refused(work: Promise<unknown>): Promise<AppError> {
  try {
    await work;
  } catch (error) {
    expect(isAppError(error)).toBe(true);
    return error as AppError;
  }
  throw new Error("The work was expected to fail, and it did not.");
}

function thrownBy(work: () => unknown): AppError {
  try {
    work();
  } catch (error) {
    expect(isAppError(error)).toBe(true);
    return error as AppError;
  }
  throw new Error("The call was expected to fail, and it did not.");
}

test("a list with nothing in it asks the database nothing at all", async () => {
  const { database: d1, asked } = quiet();
  await opened(d1).database.atomic([]);

  expect(asked.prepared).toEqual([]);
  expect(asked.batches).toEqual([]);
});

test("a step becomes the write and the guard, in that order and next to each other", async () => {
  const { database: d1, asked } = quiet();
  const { database } = opened(d1);

  await database.atomic([
    database.query.insertInto("orders").values({ amount: 1 }),
    database.expectRows(database.query.updateTable("orders").set({ amount: 2 }), 1, "step_one"),
  ]);

  expect(asked.batches).toEqual([3]);
  expect(asked.prepared[0]).toMatch(/^insert into/);
  expect(asked.prepared[1]).toMatch(/^update/);
  // The guard reads `changes()`, which is of the statement just before it, and it can only
  // fail into a path that begins with a mark no path of JSON ever begins with.
  expect(asked.prepared[2]).toBe(
    "select case when changes() = ? then 1 else json_extract('{}', '!' || ?) end",
  );
});

test("the rows a step expects are a whole count, and nothing else is sent", () => {
  const { database: d1, asked } = quiet();
  const { database } = opened(d1);
  const query = database.query.updateTable("orders").set({ amount: 1 });

  for (const rows of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
    const error = thrownBy(() => database.expectRows(query, rows));
    expect(error.kind).toBe("invalid");
    expect(error.code).toBe("rows_invalid");
    expect(error.fields).toEqual(["rows"]);
  }
  expect(asked.prepared).toEqual([]);
});

test("the code of a step is a code, and a text that is not one never reaches the database", () => {
  const { database: d1, asked } = quiet();
  const { database } = opened(d1);
  const query = database.query.updateTable("orders").set({ amount: 1 });

  for (const code of ["", "Step_One", "step one", "step-one", "1_step", "step__one", "step_"]) {
    const error = thrownBy(() => database.expectRows(query, 1, code));
    expect(error.kind).toBe("invalid");
    expect(error.code).toBe("code_invalid");
    expect(error.fields).toEqual(["code"]);
  }
  expect(asked.prepared).toEqual([]);
});

test("a step carries nothing a project could read, copy or add to", () => {
  const { database } = opened(quiet().database);
  const step = database.expectRows(database.query.updateTable("orders").set({ amount: 1 }), 1);

  // Everything it stands for is held aside, by the client that made it. A mark kept in a
  // property, even a hidden one, travels with a `{ ...step }`; a key of a `WeakMap` does not.
  expect(Object.keys(step)).toEqual([]);
  expect(Object.getOwnPropertySymbols(step)).toEqual([]);
  expect(Object.isFrozen(step)).toBe(true);
});

test("a copy of a step is not a step", async () => {
  const { database: d1, asked } = quiet();
  const { database } = opened(d1);
  const step = database.expectRows(database.query.updateTable("orders").set({ amount: 1 }), 1);

  const error = await refused(database.atomic([{ ...step }]));

  expect(error.code).toBe("statement_unknown");
  expect(asked.batches).toEqual([]);
});

test("a step that this client did not make is refused before anything is sent", async () => {
  const { database: d1, asked } = quiet();
  const { database } = opened(d1);

  // What another copy of the package, or a project writing one by hand, would hand over.
  const stranger = Object.freeze({}) as Statement;
  const error = await refused(database.atomic([stranger]));

  expect(error.kind).toBe("internal");
  expect(error.code).toBe("statement_unknown");
  expect(asked.batches).toEqual([]);
});

test("a step that is not an object at all is refused the same way", async () => {
  const { database: d1, asked } = quiet();
  const { database } = opened(d1);

  const error = await refused(database.atomic(["step_one" as unknown as Statement]));

  expect(error.code).toBe("statement_unknown");
  expect(asked.batches).toEqual([]);
});

test("closing the client closes nothing, because it opened nothing", async () => {
  const { database } = opened(quiet().database);
  const kysely = database.query as Kysely<Tables>;
  // A query by the way of Kysely first: the driver is started when one goes through it,
  // and what was never started is never closed either.
  await kysely.selectFrom("orders").select("id").execute();

  await expect(kysely.destroy()).resolves.toBeUndefined();
});

test("the guard of another batch is not a code of this one", async () => {
  // The database names a path that looks like ours, with a code no step of this `atomic()`
  // wrote. Nothing of what the database said is taken for a code of the application.
  const { database } = opened(failing("D1_ERROR: bad JSON path: '!step_of_nobody': SQLITE_ERROR"));

  const error = await refused(
    database.atomic([
      database.expectRows(database.query.updateTable("orders").set({ amount: 1 }), 1, "step_mine"),
    ]),
  );

  expect(error.kind).toBe("conflict");
  expect(error.code).toBe("rows_unexpected");
});

test("a binding that throws where it would have answered is read the same way", () => {
  // `bind` of D1 throws where the statement and the parameters do not go together. That
  // happens before any promise exists, and it is still the database refusing the query.
  const d1: D1Binding = {
    prepare: () => {
      throw new Error("D1_ERROR: too many SQL variables: SQLITE_ERROR");
    },
    batch: () => Promise.resolve([]),
  };
  const { database } = opened(d1);

  return expect(
    database.run(database.query.selectFrom("orders").select("id")),
  ).rejects.toMatchObject({ kind: "internal", code: "database_failed" });
});

test("a failure of SQLite that is not in the table is the database failing", async () => {
  const { database } = opened(failing("D1_ERROR: no such table: orders: SQLITE_ERROR"));

  const error = await refused(database.run(database.query.selectFrom("orders").select("id")));

  expect(error.kind).toBe("internal");
  expect(error.code).toBe("database_failed");
  expect(error.message).not.toMatch(/orders|no such table/);
});

test("a write of the database that was in the way is a conflict of writes", async () => {
  const { database } = opened(failing("D1_ERROR: database is locked: SQLITE_BUSY"));

  const error = await refused(
    database.atomic([database.query.insertInto("orders").values({ amount: 1 })]),
  );

  expect(error.code).toBe("write_conflict");
});

test("an answer that is lost is unknown for a write and a failure for a read", async () => {
  const { database } = opened(failing("Network connection lost."));

  const write = await refused(
    database.atomic([database.query.insertInto("orders").values({ amount: 1 })]),
  );
  expect(write.kind).toBe("outcome_unknown");
  expect(write.code).toBe("write_outcome_unknown");

  const read = await refused(database.run(database.query.selectFrom("orders").select("id")));
  expect(read.kind).toBe("dependency_failed");
  expect(read.code).toBe("database_unavailable");
});

test("something that is not an error at all still says what it says about the write", async () => {
  const { database } = opened(binding(() => Promise.reject("a text, and not an error")).database);

  const error = await refused(database.run(database.query.selectFrom("orders").select("id")));

  expect(error.code).toBe("database_unavailable");
  expect(error.message).not.toContain("a text");
});

test("what the database said is read from the error and from its cause", async () => {
  const outer = new Error("D1_ERROR");
  outer.cause = new Error("UNIQUE constraint failed: orders.tag");
  const { database } = opened(binding(() => Promise.reject(outer)).database);

  const error = await refused(
    database.atomic([database.query.insertInto("orders").values({ amount: 1 })]),
  );

  expect(error.code).toBe("row_exists");
});

test("nobody waits past the limit, and what the database answers after it is nobody's", async () => {
  let late: ((answer: D1Answer) => void) | undefined;
  const { database } = opened(
    binding(() => new Promise<D1Answer>((resolve) => (late = resolve))).database,
    10,
  );

  const error = await refused(database.run(database.query.selectFrom("orders").select("id")));
  expect(error.code).toBe("database_timeout");

  // The query was still running, and its answer arriving afterwards is nothing to anybody.
  expect(late).toBeTypeOf("function");
  late?.(EMPTY);
});

test("a write run on its own, past the limit, is an outcome nobody knows either", async () => {
  // `atomic()` knows it writes; `run()` has to read it from the query it was given.
  const { database } = opened(binding(() => new Promise<D1Answer>(() => {})).database, 10);

  const error = await refused(
    database.run(database.query.insertInto("orders").values({ amount: 1 })),
  );

  expect(error.kind).toBe("outcome_unknown");
  expect(error.code).toBe("write_outcome_unknown");
});

test("and a read run past the limit is the database failing", async () => {
  const { database } = opened(binding(() => new Promise<D1Answer>(() => {})).database, 10);

  const error = await refused(database.run(database.query.selectFrom("orders").select("id")));

  expect(error.kind).toBe("dependency_failed");
  expect(error.code).toBe("database_timeout");
});

test("a write that answers after the limit is an outcome nobody knows", async () => {
  const { database } = opened(binding(() => new Promise<D1Answer>(() => {})).database, 10);

  const error = await refused(
    database.atomic([database.query.insertInto("orders").values({ amount: 1 })]),
  );

  expect(error.kind).toBe("outcome_unknown");
  expect(error.code).toBe("write_outcome_unknown");
});

test("a query that fails after the limit has gone is a failure nobody is told about", async () => {
  // The promise nobody waits for still rejects, and an unhandled rejection of it would end
  // the process of a service. Nothing here listens, and the test ends with the runtime quiet.
  const { database } = opened(
    binding(
      () =>
        new Promise<D1Answer>((_resolve, reject) =>
          setTimeout(() => reject(new Error("D1_ERROR: SQLITE_ERROR")), 10),
        ),
    ).database,
    5,
  );

  const error = await refused(database.run(database.query.selectFrom("orders").select("id")));
  expect(error.code).toBe("database_timeout");
  await new Promise((resolve) => setTimeout(resolve, 40));
});

test("the rows of a read come back, and the count of a write comes from the database", async () => {
  const { database } = opened(
    binding(() => Promise.resolve({ results: [{ id: 1, amount: 2 }], meta: { changes: 3 } }))
      .database,
  );

  expect(await database.run(database.query.selectFrom("orders").selectAll())).toEqual([
    { id: 1, amount: 2 },
  ]);

  const written = await database.query.updateTable("orders").set({ amount: 1 }).executeTakeFirst();
  expect(written.numUpdatedRows).toBe(3n);
});

test("a database that counts nothing leaves the count out instead of saying zero", async () => {
  const { database } = opened(quiet().database);

  const written = await database.query.updateTable("orders").set({ amount: 1 }).executeTakeFirst();

  expect(written.numUpdatedRows).toBe(0n);
});

test("the transaction of Kysely is refused at run time, as the type refuses it before", async () => {
  const { database } = opened(quiet().database);
  const kysely = database.query as Kysely<Tables>;

  const error = await refused(kysely.transaction().execute(async () => 1));

  expect(error.kind).toBe("unsupported");
  expect(error.code).toBe("transaction_unsupported");
});

test("a query is answered whole, and never read in parts", async () => {
  const { database } = opened(quiet().database);
  const kysely = database.query as Kysely<Tables>;

  const stream = kysely.selectFrom("orders").selectAll().stream();
  const error = await refused(stream.next());

  expect(error.kind).toBe("unsupported");
  expect(error.code).toBe("stream_unsupported");
});

test("the check of health fails with the database, and says nothing of it", async () => {
  const { health } = opened(failing("D1_ERROR: no such table: orders: SQLITE_ERROR"));

  const error = await refused(health.run(AbortSignal.timeout(1000)));

  expect(error.code).toBe("database_failed");
});
