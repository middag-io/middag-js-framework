/**
 * Where a transaction gets its connection from, proved without a database.
 *
 * What is here is the lending itself: one connection for each context, one transaction
 * at a time on it, and what happens to a query that was waiting when the transaction
 * before it was undone by its limit. None of that needs Postgres to answer — it needs a
 * connection that counts what it was asked, which is what these tests give it.
 */
import { endContext, createContext, isAppError } from "@middag-io/framework";
import type { Context } from "@middag-io/framework";
import { memoryLogger } from "@middag-io/framework/testing";
import { expect, test } from "vitest";
import { OneAtATime, ofContext, onePerCall, transactionOpen } from "../src/lending.js";
import type { Closes, Ended } from "../src/lending.js";

const FINE: Ended = { broken: false, byLimit: false };
const BY_LIMIT: Ended = { broken: false, byLimit: true };
const BROKEN: Ended = { broken: true, byLimit: false };

function contextOf(): Context {
  return createContext({ requestId: "r1", origin: "api", log: memoryLogger() });
}

/** A connection that answers nothing and remembers whether it was closed. */
function connection(): Closes & { closed: number } {
  return {
    closed: 0,
    async query() {
      return { rows: [], rowCount: 0 };
    },
    on() {
      return this;
    },
    off() {
      return this;
    },
    async end() {
      this.closed += 1;
    },
  };
}

/** Opens a new connection each time, and says how many it opened. */
function opener(): { open: () => Promise<Closes>; made: (Closes & { closed: number })[] } {
  const made: (Closes & { closed: number })[] = [];
  return {
    made,
    open: async () => {
      const one = connection();
      made.push(one);
      return one;
    },
  };
}

const soon = async (): Promise<void> => new Promise((ok) => setTimeout(ok, 0));

test("one at a time: the second waits for the first to give it back", async () => {
  const lock = new OneAtATime();
  await lock.take();
  let second = false;
  const waiting = lock.take().then(() => void (second = true));
  await soon();
  expect(second).toBe(false);
  expect(lock.waiting).toBe(1);
  lock.give(FINE);
  await waiting;
  expect(second).toBe(true);
  // It passed straight from one to the other and was never free in between.
  expect(lock.busy).toBe(true);
});

test("they are served in the order they asked", async () => {
  const lock = new OneAtATime();
  await lock.take();
  const order: number[] = [];
  const all = [1, 2, 3].map(async (which) => {
    await lock.take();
    order.push(which);
    lock.give(FINE);
  });
  lock.give(FINE);
  await Promise.all(all);
  expect(order).toEqual([1, 2, 3]);
});

test("a transaction undone by its limit refuses everybody already waiting", async () => {
  const lock = new OneAtATime();
  await lock.take();
  const waiting = [lock.take(), lock.take()];
  await soon();
  lock.give(BY_LIMIT);

  for (const one of waiting) {
    const error = await one.catch((said: unknown) => said);
    expect(isAppError(error)).toBe(true);
    expect((error as { code: string }).code).toBe("transaction_open");
  }
  // And it is free again: what comes after the refusals is somebody else's query.
  expect(lock.busy).toBe(false);
  await lock.take();
  expect(lock.busy).toBe(true);
});

test("a query that arrives after the limit ran out is not refused", async () => {
  const lock = new OneAtATime();
  await lock.take();
  lock.give(BY_LIMIT);
  await lock.take();
  expect(lock.busy).toBe(true);
});

test("the refusal says it was a transaction of this context", () => {
  const refusal = transactionOpen();
  expect(refusal.kind).toBe("internal");
  expect(refusal.code).toBe("transaction_open");
  expect(refusal.message).toContain("undone by its limit");
});

test("one context, one connection: the second query finds the first one open", async () => {
  const context = contextOf();
  const { open, made } = opener();
  const lends = ofContext(context, "postgres://one", open);

  const first = await lends();
  first.giveBack(FINE);
  const second = await lends();
  second.giveBack(FINE);

  expect(made).toHaveLength(1);
  expect(first.client).toBe(second.client);
});

test("two addresses in one context are two connections", async () => {
  const context = contextOf();
  const { open, made } = opener();
  await (await ofContext(context, "postgres://one", open)()).giveBack(FINE);
  await (await ofContext(context, "postgres://two", open)()).giveBack(FINE);
  expect(made).toHaveLength(2);
});

test("two contexts are two connections, even at the same address", async () => {
  const { open, made } = opener();
  const one = await ofContext(contextOf(), "postgres://one", open)();
  one.giveBack(FINE);
  const other = await ofContext(contextOf(), "postgres://one", open)();
  other.giveBack(FINE);
  expect(made).toHaveLength(2);
});

test("two queries of one context wait for each other", async () => {
  const context = contextOf();
  const { open } = opener();
  const lends = ofContext(context, "postgres://one", open);

  const first = await lends();
  let secondCame = false;
  const second = lends().then((lent) => {
    secondCame = true;
    return lent;
  });
  await soon();
  expect(secondCame).toBe(false);

  first.giveBack(FINE);
  (await second).giveBack(FINE);
  expect(secondCame).toBe(true);
});

test("a query that waited for a transaction undone by its limit does not run", async () => {
  const context = contextOf();
  const { open } = opener();
  const lends = ofContext(context, "postgres://one", open);

  const holding = await lends();
  const waited = lends();
  await soon();
  holding.giveBack(BY_LIMIT);

  const error = await waited.catch((said: unknown) => said);
  expect((error as { code: string }).code).toBe("transaction_open");
});

test("the end of the context closes the connection, once", async () => {
  const context = contextOf();
  const { open, made } = opener();
  const lends = ofContext(context, "postgres://one", open);
  (await lends()).giveBack(FINE);

  await endContext(context);
  await endContext(context);
  expect(made[0]?.closed).toBe(1);
});

test("a copy of the context ends the same connection", async () => {
  const context = contextOf();
  const { open, made } = opener();
  (await ofContext(context, "postgres://one", open)()).giveBack(FINE);

  await endContext({ ...context, customerRef: "c1" });
  expect(made[0]?.closed).toBe(1);
});

test("after the context ended, nothing else is lent on it", async () => {
  const context = contextOf();
  const { open, made } = opener();
  const lends = ofContext(context, "postgres://one", open);
  (await lends()).giveBack(FINE);
  await endContext(context);

  const error = await lends().catch((said: unknown) => said);
  expect((error as { code: string }).code).toBe("context_ended");
  // And nothing was opened behind the close: a second connection here would live until
  // the isolate died, with nobody left to end it.
  expect(made).toHaveLength(1);
});

test("a context that ends nothing is refused before a connection is opened", async () => {
  const { open, made } = opener();
  const stranger = { ...contextOf() } as Context;
  // A copy made by hand, with the symbol of the end dropped, is what `structuredClone`
  // leaves behind. It closes nothing, so it may not open anything either.
  const bare: Context = JSON.parse(
    JSON.stringify({ ...stranger, log: undefined, signal: undefined }),
  ) as Context;

  const error = await ofContext(bare, "postgres://one", open)().catch((said: unknown) => said);
  expect((error as { code: string }).code).toBe("context_ended");
  expect(made).toHaveLength(0);
});

test("a connection given back broken is closed, and the next query opens another", async () => {
  const context = contextOf();
  const { open, made } = opener();
  const lends = ofContext(context, "postgres://one", open);

  (await lends()).giveBack(BROKEN);
  await soon();
  expect(made[0]?.closed).toBe(1);

  (await lends()).giveBack(FINE);
  expect(made).toHaveLength(2);
});

test("a connection that could not be opened leaves the lending free for the next one", async () => {
  const context = contextOf();
  let first = true;
  const lends = ofContext(context, "postgres://one", async () => {
    if (first) {
      first = false;
      throw new Error("the database refused the connection");
    }
    return connection();
  });

  await expect(lends()).rejects.toThrow("refused the connection");
  // Without giving the lending back, this would wait for a transaction that never was.
  const after = await lends();
  expect(after.client).toBeDefined();
  after.giveBack(FINE);
});

test("a close that refuses is not an error of the work that had already ended", async () => {
  // Ending a connection the database has already taken away throws, and that throwing
  // says nothing about the query that ran on it. Nothing may be left unhandled either.
  const context = contextOf();
  const angry: Closes = {
    async query() {
      return { rows: [], rowCount: 0 };
    },
    on() {
      return this;
    },
    off() {
      return this;
    },
    async end() {
      throw new Error("this connection is long gone");
    },
  };
  const lends = ofContext(context, "postgres://one", async () => angry);

  (await lends()).giveBack(BROKEN);
  await soon();
  // The lending is free, and the next query opens again rather than waiting on a
  // connection whose close went wrong.
  const after = await lends();
  expect(after.client).toBe(angry);
  after.giveBack(FINE);

  const alone = onePerCall(async () => angry);
  (await alone()).giveBack(FINE);
  await soon();
});

test("with no context, every call opens one and closes it", async () => {
  const { open, made } = opener();
  const lends = onePerCall(open);

  const first = await lends();
  first.giveBack(FINE);
  const second = await lends();
  second.giveBack(FINE);
  await soon();

  expect(made).toHaveLength(2);
  expect(made.map((one) => one.closed)).toEqual([1, 1]);
});
