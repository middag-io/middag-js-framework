/**
 * What the client does with the answer that arrives after nobody is waiting any more.
 *
 * This is in Node.js alone because it is read from `process`: a promise that rejects with
 * nothing listening ends a service, and the only way to prove nothing listens is to be the
 * one listening. The Workers runtime has no such event to ask.
 */
import { expect, test } from "vitest";
import { isAppError } from "@middag-io/framework";
import { openD1 } from "../src/d1.js";
import { everyCustomer } from "./support/anybody.js";
import type { D1Answer, D1Binding, D1Prepared } from "../src/d1.js";

interface Tables {
  orders: { id: number; amount: number };
}

/** A binding that fails, long after the limit of time has gone. */
function failingLate(afterMs: number): D1Binding {
  const answer = (): Promise<D1Answer> =>
    new Promise((_resolve, reject) =>
      setTimeout(() => reject(new Error("D1_ERROR: no such table: orders: SQLITE_ERROR")), afterMs),
    );
  const statement: D1Prepared = { bind: () => statement, all: answer };
  return { prepare: () => statement, batch: answer as unknown as D1Binding["batch"] };
}

test("the failure that arrives after the limit is handled, and ends no process", async () => {
  const loose: unknown[] = [];
  const watch = (reason: unknown): void => {
    loose.push(reason);
  };
  process.on("unhandledRejection", watch);

  try {
    const database = everyCustomer(openD1<Tables>({ database: failingLate(20), timeoutMs: 5 }));
    await database.run(database.query.selectFrom("orders").select("id")).catch((error: unknown) => {
      expect(isAppError(error) && error.code).toBe("database_timeout");
    });

    // Long enough for the query underneath to fail with nobody waiting for it.
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(loose).toEqual([]);
  } finally {
    process.off("unhandledRejection", watch);
  }
});
