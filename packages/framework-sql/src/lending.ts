/**
 * Where a transaction gets its connection from.
 *
 * From Node.js it is a `Pool`, and two queries at the same time get two connections. In
 * a Worker there is no pool to have: a connection belongs to the `Context` of the
 * request, is opened at its first query, and is closed when the context ends. Two
 * queries at the same time in one context therefore wait for each other, and the wait
 * counts against the limit of whoever is waiting.
 *
 * Both sides look the same to the transaction, which is the point: the clock, the
 * undoing and the reading of errors are written once.
 */
import { AppError, onContextEnd } from "@middag-io/framework";
import type { Context } from "@middag-io/framework";

/** The little of a connection that a transaction needs. */
export interface Talks {
  query(sql: string, parameters?: readonly unknown[]): Promise<QueryAnswer>;
  on(event: "error", listener: (error: unknown) => void): unknown;
  off(event: "error", listener: (error: unknown) => void): unknown;
}

export interface QueryAnswer {
  readonly rows: readonly unknown[];
  readonly rowCount: number | null;
}

/** A connection that can also be closed: what a Worker opens and ends by itself. */
export interface Closes extends Talks {
  end(): Promise<void>;
}

/** How a transaction ended, which is what the lender needs to know. */
export interface Ended {
  /** The connection is not worth keeping: the database took it away, or it failed. */
  readonly broken: boolean;
  /** It was undone because it passed its limit of time. */
  readonly byLimit: boolean;
}

/** A connection, lent for one transaction. */
export interface Lent {
  readonly client: Talks;
  giveBack(ended: Ended): void;
}

export type Lends = () => Promise<Lent>;

/**
 * One at a time, in the order they asked.
 *
 * When the one that was holding it was undone by its limit, everybody already waiting
 * is refused rather than served. The transaction began first, so its limit ends first;
 * letting the next one run now would write it alone, after the rest was undone, which
 * is the opposite of what the project asked for when it opened a transaction.
 */
export class OneAtATime {
  #busy = false;
  #waiting: { readonly ok: () => void; readonly no: (error: unknown) => void }[] = [];

  get busy(): boolean {
    return this.#busy;
  }

  get waiting(): number {
    return this.#waiting.length;
  }

  async take(): Promise<void> {
    if (!this.#busy) {
      this.#busy = true;
      return;
    }
    await new Promise<void>((ok, no) => {
      this.#waiting.push({ ok, no });
    });
  }

  give(ended: Ended): void {
    if (ended.byLimit) {
      const waiting = this.#waiting.splice(0);
      this.#busy = false;
      for (const one of waiting) one.no(transactionOpen());
      return;
    }
    const next = this.#waiting.shift();
    if (next === undefined) {
      this.#busy = false;
      return;
    }
    // It stays busy: what it is holding passes straight to the next one in line.
    next.ok();
  }
}

/** What a query that waited for a transaction that was undone by its limit answers. */
export function transactionOpen(): AppError {
  return new AppError({
    kind: "internal",
    code: "transaction_open",
    message:
      "A transaction of this context was open and was undone by its limit, so this query, " +
      "which was waiting for the same connection, did not run.",
  });
}

/** What a context holds, for one address. */
interface Held {
  readonly lock: OneAtATime;
  client: Closes | undefined;
  /** Whether the close of this address was already given to the context. */
  registered: boolean;
  ended: boolean;
}

const byContext = new WeakMap<Context, Map<string, Held>>();

/** What this context holds for this address, made the first time it is asked for. */
function heldBy(context: Context, address: string): Held {
  let held = byContext.get(context);
  if (held === undefined) {
    held = new Map<string, Held>();
    byContext.set(context, held);
  }
  const already = held.get(address);
  if (already !== undefined) return already;
  const made: Held = {
    lock: new OneAtATime(),
    client: undefined,
    registered: false,
    ended: false,
  };
  held.set(address, made);
  return made;
}

/**
 * The connection of one context and one address: opened at the first query, kept for
 * the ones after it, and closed when the context ends.
 *
 * With three users of the database a request holds up to three connections, one for
 * each address, and the `README.md` says so beside the limit of connections of a
 * Worker.
 */
export function ofContext(context: Context, address: string, open: () => Promise<Closes>): Lends {
  return async (): Promise<Lent> => {
    const held = heldBy(context, address);
    await held.lock.take();
    if (held.ended) {
      held.lock.give({ broken: false, byLimit: false });
      throw new AppError({
        kind: "internal",
        code: "context_ended",
        message: "The context has ended, and its connection to the database was closed.",
      });
    }
    if (held.client === undefined) {
      try {
        // Registered **before** the connection is opened, and once: a promise nobody
        // waited for must not be able to open one that nobody closes.
        if (!held.registered) {
          onContextEnd(context, async () => {
            held.ended = true;
            const open = held.client;
            held.client = undefined;
            await open?.end();
          });
          held.registered = true;
        }
        held.client = await open();
      } catch (error) {
        held.lock.give({ broken: false, byLimit: false });
        throw error;
      }
    }
    const client = held.client as Closes;
    return {
      client,
      giveBack: (ended: Ended) => {
        if (ended.broken) {
          held.client = undefined;
          void client.end().catch(() => undefined);
        }
        held.lock.give(ended);
      },
    };
  };
}

/**
 * A connection of its own, opened and closed around one transaction.
 *
 * This is what a call with no context gets — `may()`, and the check at the start — and
 * what every call gets in a Worker that was given no context. The close is in a
 * `finally` of its own, and what it says never replaces what the work said: a reader of
 * the error wants to know why the query failed, not what the socket complained about
 * afterwards.
 */
export function onePerCall(open: () => Promise<Closes>): Lends {
  return async (): Promise<Lent> => {
    const client = await open();
    return {
      client,
      giveBack: () => {
        void client.end().catch(() => undefined);
      },
    };
  };
}
