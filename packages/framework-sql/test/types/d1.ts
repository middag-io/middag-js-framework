/**
 * What the types of the D1 client say, proved by the compiler and by nothing else. This
 * file is type-checked by `tsconfig.test.json` and is run by no test.
 */
import type { Context } from "@middag-io/framework";
import type { Database, PostgresDatabase } from "../../src/client.js";
import type { D1Binding } from "../../src/d1.js";
import { openD1 } from "../../src/d1.js";

interface Tables {
  orders: { id: number; amount: number };
}

declare const binding: D1Database;

/**
 * The binding of the runtime fits the shape this package declares. Without this line the
 * shape is only ever compared with itself, and a shape nobody confronts with the original
 * is the same mistake as a guard nobody tries to get past.
 */
export const fits: D1Binding = binding;

const store = openD1<Tables>({ database: binding, timeoutMs: 1000 });
declare const anybody: Context;
const database = store.customers.for(anybody);

// D1 has no open transaction, and the type is where that is said.
// @ts-expect-error -- `transaction` is of `PostgresDatabase`, and this is a `Database`.
database.transaction(async () => {});

// The error above is the missing method and nothing else: the same call on the Postgres
// type compiles, so the line above cannot be passing for another reason.
declare const postgres: PostgresDatabase<Tables>;
export const transacted: Promise<number> = postgres.transaction(async (tx: Database<Tables>) => {
  await tx.run(tx.query.selectFrom("orders").select("id"));
  return 1;
});

// `query` builds a query and never runs one of its own: what runs it is `run` or `atomic`.
// @ts-expect-error -- `transaction` is not one of the methods `query` carries.
database.query.transaction();

// And the step of `atomic()` cannot be written by hand: the symbol that marks it is not
// exported, so nothing outside this package can make one.
// @ts-expect-error -- an empty object is not a `Statement`.
await database.atomic([{}]);
