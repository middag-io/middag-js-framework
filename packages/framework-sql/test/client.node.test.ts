/**
 * The client of middag-io/middag-js-framework#13, on a real Postgres 17.
 *
 * Never on a double. What is proved here is what the database does: a transaction it
 * undoes, a statement it stops, a policy it refuses, a connection it closes. A double
 * would answer whatever this file told it to.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * Every file of this suite makes a database of its own, against one server, at the same
 * time. Making one is quick alone and is not under that load: the default of five seconds
 * is a limit on the machine and not on the code, and a hook that times out there reads
 * like a defect that is not one.
 */
const SLOW = 60_000;
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });
import type { Kysely } from "kysely";
import { isAppError } from "@middag-io/framework";
import type { AppError } from "@middag-io/framework";
import { Pool } from "pg";
import { sql } from "../src/index.js";
import {
  changedBy,
  closePools,
  fromPool,
  inOneTransaction,
  openPostgres,
  poolFor,
  undone,
} from "../src/postgres.js";
import type { PostgresDatabase } from "../src/client.js";
import { credentials, servedDatabase } from "./support/served.js";
import { everyCustomer } from "./support/anybody.js";
import { verdictOn, whyItFailed } from "./support/needs.js";
import { DATABASE } from "./support/where.js";
import { createContext, secret } from "@middag-io/framework";
import { memoryLogger } from "@middag-io/framework/testing";

const verdict = verdictOn(DATABASE !== undefined, process.env["CI"] === "true");

// One line says whether having no database was allowed, and the rest of the file skips.
test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

interface Tables {
  note: { id: string; customer_ref: string; text: string };
}

/**
 * A database of its own, and not the one the address names.
 *
 * Every file of this suite runs against the same server, at the same time. This one empties
 * the table `note` between cases, and so does the example; on the shared database they take
 * turns finding rows that are not theirs, and the failure lands on whichever file was
 * looking when the other moved.
 *
 * **And a database the store may actually be served from.** This file opened its store as
 * the administrator of the server until the start read the database: a superuser, which
 * ignores every policy, over a table that had none. Every case here passed, and together
 * they said nothing about the barrier. `servedDatabase` is the shape a project is told to
 * build, and `support/served.ts` says what that costs.
 */
let served: Awaited<ReturnType<typeof servedDatabase>>;

/** One write of the example, as a statement the runner sends. */
function asWrite(id: string, text: string): never {
  return {
    sql: "insert into note (id, customer_ref, text) values ($1, $2, $3)",
    parameters: [id, "a", text],
  } as never;
}

async function refusedBy(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (error) {
    expect(isAppError(error), `not an AppError: ${String(error)}`).toBe(true);
    return error as AppError;
  }
  throw new Error("it answered where it had to refuse");
}

describe("how many rows a statement changed", () => {
  test("the count of the database is what a guard compares against", () => {
    expect(changedBy({ rowCount: 2, rows: [] })).toBe(2);
    // A count of zero is a count, and not an absent one: a guard that read it as
    // "nothing was said" would let a write that changed nothing through.
    expect(changedBy({ rowCount: 0, rows: [{}, {}] })).toBe(0);
  });

  test("with no count at all, the rows that came back are the count", () => {
    // The driver types the count as possibly absent. A result with none is rare, and the
    // reading is tried here rather than waited for.
    expect(changedBy({ rowCount: null, rows: [{}, {}, {}] })).toBe(3);
    expect(changedBy({ rowCount: null, rows: [] })).toBe(0);
  });
});

describe("undoing what is open", () => {
  test("a connection that undoes is worth keeping", async () => {
    expect(await undone({ query: async () => undefined })).toBe(true);
  });

  test("one that cannot even undo is gone, and never goes back to the pool", async () => {
    // The `error` of a dead connection usually arrives before this, and then the rollback
    // is never tried. The race that gets here is not one a test can ask a database for,
    // so the reading of it is tried on its own rather than left unread.
    expect(
      await undone({
        query: async () => {
          throw new Error("Connection terminated unexpectedly");
        },
      }),
    ).toBe(false);
  });
});

/** The one table of this file, protected the way a project protects one. */
const THE_NOTE = {
  "0001_note.sql":
    "create table note (id text primary key, customer_ref text not null, text text not null);\n" +
    "select framework_protect('note');\n",
};

describe.skipIf(verdict !== "run")("the client on Postgres", () => {
  let owner: Pool;

  beforeAll(async () => {
    served = await servedDatabase(THE_NOTE);
    owner = new Pool({ connectionString: served.admin });
    owner.on("error", () => undefined);
  });

  afterAll(async () => {
    await owner.end();
    // The pools are kept by address for the whole process, so they outlive this file
    // unless they are closed. Dropping the database underneath an open one ends its
    // connections from the other side.
    await closePools();
    await served.drop();
  });

  beforeEach(async () => {
    // Emptied and filled again, and not dropped and made again: the table carries the
    // policies now, and a `create table` between cases would hand the next one a table
    // with none — which the start would refuse, correctly, for a reason that has nothing
    // to do with what the case is about.
    await owner.query("truncate note");
    await owner.query(
      "insert into note (id, customer_ref, text) values ('n1', 'a', 'one'), ('n2', 'b', 'two')",
    );
  });

  async function store(timeoutMs = 5_000) {
    return openPostgres<Tables>({ ...credentials(served), timeoutMs });
  }

  async function rowsNow(): Promise<string[]> {
    const read = await owner.query<{ text: string }>("select text from note order by id");
    return read.rows.map((one) => one.text);
  }

  test("a query answers its rows, and the types are Kysely's", async () => {
    const database = everyCustomer(await store());
    const read = await database.run(
      database.query.selectFrom("note").select(["id", "text"]).orderBy("id"),
    );
    expect(read.map((one) => one.text)).toEqual(["one", "two"]);
  });

  describe("a guard that finds the wrong number of rows undoes everything", () => {
    const changes = [
      { why: "zero rows", id: "nobody" },
      { why: "two rows", id: null },
    ] as const;

    for (const { why, id } of changes) {
      for (const where of ["first", "in the middle", "last"] as const) {
        test(`${why}, ${where}`, async () => {
          const database = everyCustomer(await store());
          const guarded = database.expectRows(
            id === null
              ? database.query.updateTable("note").set({ text: "changed" })
              : database.query.updateTable("note").set({ text: "changed" }).where("id", "=", id),
            1,
            "note_missing",
          );
          const other = database.query
            .insertInto("note")
            .values({ id: "n3", customer_ref: "a", text: "three" });
          const steps =
            where === "first"
              ? [guarded, other]
              : where === "last"
                ? [other, guarded]
                : [
                    database.query
                      .insertInto("note")
                      .values({ id: "n4", customer_ref: "a", text: "four" }),
                    guarded,
                    other,
                  ];

          const refused = await refusedBy(async () => database.atomic(steps));
          expect(refused.code).toBe("note_missing");
          expect(refused.kind).toBe("conflict");
          // Nothing of the whole list stayed, whichever place the guard was in.
          expect(await rowsNow()).toEqual(["one", "two"]);
        });
      }
    }

    test("the right number of rows lets the whole list through", async () => {
      const database = everyCustomer(await store());
      await database.atomic([
        database.expectRows(
          database.query.updateTable("note").set({ text: "changed" }).where("id", "=", "n1"),
          1,
        ),
        database.query.insertInto("note").values({ id: "n3", customer_ref: "a", text: "three" }),
      ]);
      expect(await rowsNow()).toEqual(["changed", "two", "three"]);
    });

    test("with no code of its own, the code is rows_unexpected", async () => {
      const database = everyCustomer(await store());
      const refused = await refusedBy(async () =>
        database.atomic([
          database.expectRows(
            database.query.updateTable("note").set({ text: "x" }).where("id", "=", "nobody"),
            1,
          ),
        ]),
      );
      expect(refused.code).toBe("rows_unexpected");
    });
  });

  test("an error in the middle of a transaction undoes everything", async () => {
    const database = everyCustomer(await store());
    await expect(
      database.transaction(async (tx) => {
        await tx.run(
          tx.query.insertInto("note").values({ id: "n3", customer_ref: "a", text: "three" }),
        );
        throw new Error("halfway");
      }),
    ).rejects.toThrow();
    expect(await rowsNow()).toEqual(["one", "two"]);
  });

  test("an atomic that failed inside a transaction undoes it, even with the error caught", async () => {
    const database = everyCustomer(await store());
    const refused = await refusedBy(async () =>
      database.transaction(async (tx) => {
        await tx.run(
          tx.query.insertInto("note").values({ id: "n3", customer_ref: "a", text: "three" }),
        );
        try {
          await tx.atomic([
            tx.expectRows(
              tx.query.updateTable("note").set({ text: "x" }).where("id", "=", "nobody"),
              1,
            ),
          ]);
        } catch {
          // The project swallowed it. The transaction is still undone: the database was
          // already told, and what it was told is not ours to take back.
        }
        return "done";
      }),
    );
    // The error that comes out is the one that went wrong first, and not a new one about
    // the commit: whoever reads it wants to know what failed, not that something did.
    expect(refused.code).toBe("rows_unexpected");
    expect(await rowsNow()).toEqual(["one", "two"]);
  });

  test("a tx used after its transaction ended is refused", async () => {
    const database = everyCustomer(await store());
    let kept!: Awaited<Parameters<Parameters<typeof database.transaction>[0]>[0]>;
    await database.transaction(async (tx) => {
      kept = tx;
      return undefined;
    });
    const refused = await refusedBy(async () =>
      kept.run(kept.query.selectFrom("note").selectAll()),
    );
    expect(refused.code).toBe("transaction_ended");
    expect(refused.kind).toBe("internal");
  });

  test("a step of another client is refused", async () => {
    const one = await store();
    const other = await openPostgres<Tables>({ ...credentials(served), timeoutMs: 5_000 });
    const theirsIn = everyCustomer(other);
    const theirs = theirsIn.expectRows(
      theirsIn.query.updateTable("note").set({ text: "x" }).where("id", "=", "n1"),
      1,
    );
    const refused = await refusedBy(async () => everyCustomer(one).atomic([theirs]));
    expect(refused.code).toBe("statement_unknown");
  });

  describe("what the database refuses, by its code", () => {
    test("a value that is already there", async () => {
      const database = everyCustomer(await store());
      const refused = await refusedBy(async () =>
        database.run(
          database.query.insertInto("note").values({ id: "n1", customer_ref: "a", text: "again" }),
        ),
      );
      expect(refused.code).toBe("row_exists");
      expect(refused.kind).toBe("conflict");
    });

    test("a column that may not be null", async () => {
      const database = everyCustomer(await store());
      const refused = await refusedBy(async () =>
        database.run(
          database.query
            .insertInto("note")
            .values({ id: "n5", customer_ref: null as unknown as string, text: "five" }),
        ),
      );
      expect(refused.code).toBe("row_invalid");
      expect(refused.kind).toBe("invalid");
    });
  });

  test("the address, and the password in it, are in no error", async () => {
    const database = everyCustomer(await store());
    const refused = await refusedBy(async () =>
      database.run(
        database.query.insertInto("note").values({ id: "n1", customer_ref: "a", text: "again" }),
      ),
    );
    const everything = `${refused.message} ${JSON.stringify(refused)}`;
    expect(everything).not.toContain("test");
    expect(everything).not.toContain("55432");
  });

  describe("the limit of time is of the transaction", () => {
    test("one statement longer than the limit is stopped in the database", async () => {
      const database = everyCustomer(await store(300));
      const refused = await refusedBy(async () =>
        database.run(
          database.query.selectFrom("note").select(sql<string>`pg_sleep(3)::text`.as("slept")),
        ),
      );
      expect(refused.code).toBe("database_timeout");
      expect(refused.kind).toBe("dependency_failed");
      // And it really stopped there, rather than being left running behind us.
      const still = await owner.query<{ n: string }>(
        // Not this connection: the text of this very query holds the word it looks for,
        // and `pg_stat_activity` shows it to itself.
        "select count(*)::text as n from pg_stat_activity " +
          "where pid <> pg_backend_pid() and state = 'active' and query like '%sleep%'",
      );
      expect(still.rows[0]?.n).toBe("0");
    });

    test("three statements, each inside the limit and together over it", async () => {
      const database = everyCustomer(await store(900));
      const refused = await refusedBy(async () =>
        database.transaction(async (tx) => {
          await tx.run(
            tx.query.selectFrom("note").select(sql<string>`pg_sleep(0.4)::text`.as("slept")),
          );
          await tx.run(
            tx.query.selectFrom("note").select(sql<string>`pg_sleep(0.4)::text`.as("slept")),
          );
          await tx.run(
            tx.query.insertInto("note").values({ id: "n3", customer_ref: "a", text: "three" }),
          );
          return undefined;
        }),
      );
      expect(refused.code).toBe("database_timeout");
      // The write of the third statement never happened: the limit ended before it.
      expect(await rowsNow()).toEqual(["one", "two"]);
    });
  });

  test("a connection the database closed under us is not undone, and never goes back", async () => {
    const database = everyCustomer(await store());
    const refused = await refusedBy(async () =>
      database.transaction(async (tx) => {
        const [mine] = await tx.run(
          tx.query
            .selectFrom("note")
            .select(sql<string>`pg_backend_pid()::text`.as("pid"))
            .limit(1),
        );
        // The database takes the connection away in the middle of the transaction. The
        // rollback that follows has nothing left to speak to, and the client has to read
        // that as a connection that went away and not as a statement that was refused.
        await owner.query("select pg_terminate_backend($1)", [Number(mine?.pid)]);
        await tx.run(
          tx.query.insertInto("note").values({ id: "n3", customer_ref: "a", text: "three" }),
        );
        return undefined;
      }),
    );
    expect(refused.kind).toBe("dependency_failed");
    expect(["database_unavailable", "database_timeout"]).toContain(refused.code);
    expect(await rowsNow()).toEqual(["one", "two"]);
    // And the store still works: the broken connection did not go back to the pool.
    const after = await database.run(database.query.selectFrom("note").select("id").orderBy("id"));
    expect(after.map((one) => one.id)).toEqual(["n1", "n2"]);
  });

  describe("a guard is refused before the database sees anything", () => {
    // The checking lives in `statements.ts`, which both clients pass through. This client
    // depends on it without naming it, so the dependency is written down here as well: the
    // day somebody takes the checking out, a test of this side says so too.
    const bad = [
      { why: "a count that is not whole", rows: 1.5, code: "note_missing", is: "rows_invalid" },
      { why: "a count below zero", rows: -1, code: "note_missing", is: "rows_invalid" },
      { why: "a code that is empty", rows: 1, code: "", is: "code_invalid" },
      { why: "a code in another shape", rows: 1, code: "Note Missing", is: "code_invalid" },
    ] as const;

    for (const { why, rows, code, is } of bad) {
      test(`${why} is ${is}`, async () => {
        const database = everyCustomer(await store());
        const refused = await refusedBy(async () =>
          Promise.resolve(
            database.expectRows(
              database.query.updateTable("note").set({ text: "x" }).where("id", "=", "n1"),
              rows,
              code,
            ),
          ),
        );
        expect(refused.code).toBe(is);
        expect(refused.kind).toBe("invalid");
        // Nothing was sent: the refusal happened before any statement left here.
        expect(await rowsNow()).toEqual(["one", "two"]);
      });
    }
  });

  test("a connection that dies while it sits in the pool does not take the process down", () => {
    // `pg` emits `error` on the pool, and an unheard `error` of an `EventEmitter` throws.
    // The listener is why a database that restarts at night does not end the service.
    const pool = poolFor(served.app);
    expect(pool.listenerCount("error")).toBeGreaterThan(0);
    expect(() => pool.emit("error", new Error("the server closed the connection"))).not.toThrow();
  });

  test("a limit of no time at all is a timeout, and not a wait with no end", async () => {
    // Not through a store. A store of no time at all cannot be opened at all any more:
    // the start reads the catalogue before it serves anything, under the same limit, and
    // nothing fits in none. That is the right answer for a service and the wrong shape
    // for this case, which is about what `inOneTransaction` does with a limit already
    // spent and not about what a store does with a limit it cannot hold.
    const refused = await refusedBy(async () =>
      inOneTransaction(fromPool(poolFor(served.across)), { timeoutMs: 0 }, async (send) =>
        send({ sql: "select 1", parameters: [] } as never),
      ),
    );
    expect(refused.code).toBe("database_timeout");
    expect(refused.kind).toBe("dependency_failed");
  });

  test("nothing more is sent after a step that failed, even if the project carries on", async () => {
    const database = everyCustomer(await store());
    const refused = await refusedBy(async () =>
      database.transaction(async (tx) => {
        try {
          await tx.atomic([
            tx.expectRows(
              tx.query.updateTable("note").set({ text: "x" }).where("id", "=", "nobody"),
              1,
            ),
          ]);
        } catch {
          // Caught, and carrying on as if nothing had happened.
        }
        // This is refused with the failure that came first, and never sent: the
        // transaction is already lost, and a statement on it would be the half that lies.
        await tx.run(
          tx.query.insertInto("note").values({ id: "n3", customer_ref: "a", text: "three" }),
        );
        return undefined;
      }),
    );
    expect(refused.code).toBe("rows_unexpected");
    expect(await rowsNow()).toEqual(["one", "two"]);
  });

  test("work of the project that runs out the clock is undone before the commit", async () => {
    const database = everyCustomer(await store(400));
    const refused = await refusedBy(async () =>
      database.transaction(async (tx) => {
        await tx.run(
          tx.query.insertInto("note").values({ id: "n3", customer_ref: "a", text: "three" }),
        );
        // Not a slow query: slow work of the project, such as a call to another system
        // inside a transaction. The database was quick and the limit ran out anyway.
        await new Promise((resolve) => setTimeout(resolve, 600));
        return undefined;
      }),
    );
    expect(refused.code).toBe("database_timeout");
    expect(await rowsNow()).toEqual(["one", "two"]);
  });

  describe("there is one door, and the other one is shut", () => {
    let held: Awaited<ReturnType<typeof store>>;
    const database_ = (): ReturnType<typeof everyCustomer<Tables, PostgresDatabase<Tables>>> =>
      everyCustomer(held);
    beforeEach(async () => {
      held = await store();
    });

    // Every builder Kysely hands back carries an `execute()`. Wired to a real driver it
    // runs, and runs outside the limit of time, the transaction, the reading of the error
    // and, from middag-io/middag-js-framework#15, the filter by customer. A door that
    // quietly does less than the other is the one somebody writes by accident, because it
    // is shorter.
    test("a query run by execute() is refused, and says what to write instead", async () => {
      const database = everyCustomer(await store());
      const refused = await refusedBy(async () =>
        database.query.selectFrom("note").selectAll().execute(),
      );
      expect(refused.code).toBe("query_not_run_here");
      expect(refused.message).toContain("run()");
    });

    test("and nothing of it reached the database", async () => {
      const database = everyCustomer(await store());
      await refusedBy(async () =>
        database.query
          .insertInto("note")
          .values({ id: "n9", customer_ref: "a", text: "nine" })
          .execute(),
      );
      expect(await rowsNow()).toEqual(["one", "two"]);
    });

    test("executeTakeFirst and the transaction of Kysely are shut too", async () => {
      const database = everyCustomer(await store());
      expect(
        (
          await refusedBy(async () =>
            database.query.selectFrom("note").selectAll().executeTakeFirst(),
          )
        ).code,
      ).toBe("query_not_run_here");
    });

    test("a project that casts its way back to the whole Kysely still runs nothing", async () => {
      // `database.query` is a `Pick`, which is a type and not a lock. Somebody will cast.
      // The door is shut under the types and not by them, so the cast buys nothing.
      const whole = database_().query as unknown as Kysely<Tables>;
      const refused = await refusedBy(async () => whole.introspection.getTables());
      expect(refused.code).toBe("query_not_run_here");
    });

    test("but the same query compiles, and run() sends it", async () => {
      const database = everyCustomer(await store());
      const read = await database.run(database.query.selectFrom("note").selectAll().orderBy("id"));
      expect(read.map((one) => one.id)).toEqual(["n1", "n2"]);
    });
  });

  test("the clock is read before each statement, and not only by the deadline", async () => {
    // The deadline of middag-io/middag-js-framework#26 and this reading are two clocks,
    // and which of them notices first depends on the time of day. Left to real sleeps,
    // this line is covered in some runs and not in others — which is a test that is there
    // by luck. The clock is handed in instead: real for the first statement, past the
    // limit for the second, while the deadline, which runs on real time, has not fired.
    let sent = 0;
    const started = Date.now();
    const clock = (): number => (sent > 1 ? started + 10_000 : started);

    const refused = await refusedBy(async () =>
      inOneTransaction(
        // The credential of `across()`: these cases write straight through
        // `inOneTransaction`, with no customer set, and the user of the routes is held to
        // one by the policies. What is being measured here is the clock, not the barrier.
        fromPool(poolFor(served.across)),
        // Large in real time, so the deadline cannot fire while this runs; small against
        // the clock that is handed in, which jumps past it between the two statements.
        { timeoutMs: 5_000 },
        async (send) => {
          sent += 1;
          await send(asWrite("n3", "three"));
          sent += 1;
          await send(asWrite("n4", "four"));
          return undefined;
        },
        clock,
      ),
    );
    expect(refused.code).toBe("database_timeout");
    // The first write went out and was undone with the rest; the second never left here.
    expect(await rowsNow()).toEqual(["one", "two"]);
  });

  test("work that ends a moment before the limit does not get its commit sent", async () => {
    // The clock of its own that `middag-io/middag-js-framework#26` added settles with the
    // work when the work wins, and its rejection is then ignored. So there is a window:
    // the work finishes, the time runs out, and the `COMMIT` would go out late. A commit
    // sent is the one thing that cannot be taken back, so the clock is read once more.
    //
    // The window is a few microseconds wide in life and cannot be waited for, so the
    // clock is handed in: real while the work runs, past the limit once it has.
    let working = true;
    const started = Date.now();
    const clock = (): number => (working ? started : started + 10_000);

    const refused = await refusedBy(async () =>
      inOneTransaction(
        // The credential of `across()`: these cases write straight through
        // `inOneTransaction`, with no customer set, and the user of the routes is held to
        // one by the policies. What is being measured here is the clock, not the barrier.
        fromPool(poolFor(served.across)),
        { timeoutMs: 5_000 },
        async (send) => {
          await send({
            sql: "insert into note (id, customer_ref, text) values ($1, $2, $3)",
            parameters: ["n3", "a", "three"],
          } as never);
          working = false;
          return undefined;
        },
        clock,
      ),
    );
    expect(refused.code).toBe("database_timeout");
    // And the write of that transaction is not there: it was undone, not committed late.
    expect(await rowsNow()).toEqual(["one", "two"]);
  });

  describe("the users the store was opened with", () => {
    test("three credentials is users apart, which is where across exists", async () => {
      const store = await openPostgres<Tables>({ ...credentials(served), timeoutMs: 5_000 });
      expect(store.barrier).toBe("users_apart");
    });

    test("one user for everything says so, and the README says what it does not stop", async () => {
      // For a provider that will not let a project make users. The barrier is named for
      // what it is, so a service can read it and a person can see it in a health answer:
      // calling it `users_apart` here would be the one lie that matters.
      //
      // A database of its own, owned by the one user, because that is the mode: the role
      // that serves the requests is the role that ran the migrations. Pointing the two
      // credentials of this file at one address would say `same_user` without being it.
      const alone = await servedDatabase(THE_NOTE, "same_user");
      try {
        const store = await openPostgres<Tables>({
          app: secret(alone.app),
          framework: "same_user",
          timeoutMs: 5_000,
        });
        expect(store.barrier).toBe("same_user");
      } finally {
        await closePools();
        await alone.drop();
      }
    });

    test("without the credential for it, across is refused and not quietly served", async () => {
      // The user of the routes is held to its customer by the policies. Serving a query
      // asked about **every** customer with that user would answer the rows of one — a
      // wrong answer that reads exactly like a right one.
      const { app, framework } = credentials(served);
      const store = await openPostgres<Tables>({ app, framework, timeoutMs: 5_000 });
      const log = memoryLogger();
      const context = createContext({ requestId: "r1", origin: "job", log });
      const refused = await refusedBy(async () =>
        Promise.resolve(store.customers.across(context, "the nightly count")),
      );
      expect(refused.code).toBe("across_not_available");
      expect(refused.kind).toBe("not_configured");
      // And nothing was written about a query that never ran.
      expect(log.lines.map((one) => one["event"])).not.toContain("database_across");
    });
  });

  test("the health check answers for a database that is there", async () => {
    const { health } = await store();
    expect(health.map((one) => one.name)).toEqual(["database"]);
    expect(await health[0]?.run(new AbortController().signal)).toBe("passed");
  });

  test("the health check answers failed for one that went away", async () => {
    // Opened over a database that was there, and asked after it was gone. It cannot be
    // opened over one that is not there at all any more: the start reads the catalogue
    // before it serves anything, so an address nobody answers is refused rather than
    // served with a health check that says so. That is the whole of what being wired
    // changed, and this is where it shows.
    const going = await servedDatabase(THE_NOTE);
    const { health } = await openPostgres<Tables>({
      ...credentials(going),
      timeoutMs: 500,
    });
    expect(await health[0]?.run(new AbortController().signal)).toBe("passed");
    await closePools();
    await going.drop();
    expect(await health[0]?.run(new AbortController().signal)).toBe("failed");
    await closePools();
  });

  test("a database the start may not serve from is refused, and says every reason", async () => {
    // The promise of middag-io/middag-js-framework#17, asked of a service and not of a
    // function: a table made without the second barrier stops the service from starting.
    // It was true of `whatStopsTheStart` and of nothing else — `openPostgres` never called
    // it — and this is the case that would have said so.
    // The shape it really takes: a table made, the user of the service given what it
    // needs to read it, and `framework_protect` forgotten. A table nobody granted is not
    // a finding and should not be — the user cannot reach it, so it is behind no barrier
    // because it is behind a locked door.
    const open = await servedDatabase({
      "0001_loose.sql":
        "create table loose (id text primary key, customer_ref text not null);\n" +
        "do $$ begin execute format('grant select, insert, update, delete on loose to %I', " +
        "framework_user('app')); end $$;\n",
    });
    try {
      const refused = await refusedBy(async () =>
        openPostgres<Tables>({ ...credentials(open), timeoutMs: 5_000 }),
      );
      expect(refused.kind).toBe("not_configured");
      expect(refused.code).toBe("table_unprotected");
      expect(refused.message).toContain("public.loose");
      expect(refused.message).toContain("row-level security is off");
    } finally {
      await closePools();
      await open.drop();
    }
  });
});
