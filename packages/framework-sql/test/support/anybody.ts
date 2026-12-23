/**
 * A context for a test, and the database of every customer.
 *
 * A store hands out no database of its own: a project asks for the one of a customer, or
 * says out loud that this piece of work is of every customer at once. The tests of the
 * client itself are of the second kind — what they prove is the sending, the undoing and
 * the limit of time, and not who the rows belong to — so they say so here, once, instead
 * of each test saying it again.
 */
import { createContext } from "@middag-io/framework";
import type { Context } from "@middag-io/framework";
import { memoryLogger } from "@middag-io/framework/testing";
import type { Database, Store } from "../../src/client.js";

/** A context with a customer, or without one. */
export function anybody(
  customerRef: string | null = null,
): Context & { lines: readonly Record<string, unknown>[] } {
  const log = memoryLogger();
  const context = createContext({
    requestId: "req-test",
    origin: "job",
    log,
    customerRef,
    actor: { type: "system", id: "the-tests" },
  });
  return { ...context, lines: log.lines };
}

/** The database of every customer, which is what a test of the client itself works on. */
export function everyCustomer<Tables, Db extends Database<Tables>>(store: Store<Tables, Db>): Db {
  return store.customers.across(anybody(), "the tests of the client itself");
}
