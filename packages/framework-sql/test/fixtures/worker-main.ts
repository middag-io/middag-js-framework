/**
 * A Worker that uses the store, for the tests that need real requests.
 *
 * `SELF.fetch` is the only way to get two requests of the Workers runtime from a test,
 * and two requests is exactly what the connection of a context is about. Everything
 * here answers JSON that says what happened, so that the test reads an answer and not
 * a stack.
 *
 * The store is made **once**, as the issue asks, and the context is made for each
 * request — except on the one path that deliberately keeps it, which is how the test
 * shows that it sees the problem.
 */
import { createContext, endContext, isAppError } from "@middag-io/framework";
import type { Context } from "@middag-io/framework";
import { memoryLogger } from "@middag-io/framework/testing";
import { openPostgres } from "../../src/postgres.js";
import type { PostgresStore } from "../../src/postgres.js";
import { theThreeUsers } from "../support/users.js";

interface Tables {
  note_of_worker: { id: string; text: string };
  // A table of the framework, which is what the store's own database is for: it lends the
  // credential `framework`, and that user is denied in the tables of the project.
  framework_customer_access: {
    actor_type: string;
    actor_id: string;
    customer_ref: string;
    until: Date | null;
  };
}

interface Bindings {
  readonly DB: { readonly connectionString: string };
  readonly DB_STRAIGHT: { readonly connectionString: string };
  readonly DB_FRAMEWORK: { readonly connectionString: string };
  readonly DB_ACROSS: { readonly connectionString: string };
}

/**
 * The three users of middag-io/middag-js-framework#18, as a Worker is given them: three
 * Hyperdrive bindings, which is what three credentials look like on this runtime.
 *
 * `note_of_worker` belongs to no customer and the store is told so. Without that the start
 * refuses this database — correctly: a table with a `customer_ref` and no policy is what
 * it is there to stop, and one with neither is a table it has to be told about.
 */
function usersOf(env: Bindings): ReturnType<typeof theThreeUsers> {
  return theThreeUsers({
    app: env.DB.connectionString,
    framework: env.DB_FRAMEWORK.connectionString,
    across: env.DB_ACROSS.connectionString,
  });
}

const stores = new Map<number, PostgresStore<Tables>>();
let kept: Context | undefined;
let made = 0;

/**
 * Made once, as a store is: the second request finds the one the first made. One for
 * each limit of time, because a test that wants a short one must not have to be the
 * first request of the file to get it.
 */
async function storeOf(env: Bindings, timeoutMs: number): Promise<PostgresStore<Tables>> {
  const already = stores.get(timeoutMs);
  if (already !== undefined) return already;
  made += 1;
  const store = await openPostgres<Tables>({
    ...usersOf(env),
    timeoutMs,
    runtime: "worker",
    withoutCustomer: ["note_of_worker"],
  });
  stores.set(timeoutMs, store);
  return store;
}

function contextOf(which: string): Context {
  return createContext({ requestId: which, origin: "api", log: memoryLogger() });
}

function said(what: Record<string, unknown>): Response {
  return Response.json(what);
}

/** What an error looks like to the test: the code when it is ours, the text otherwise. */
function readable(error: unknown): Record<string, unknown> {
  if (isAppError(error)) return { code: error.code, kind: error.kind };
  return { failed: String(error) };
}

export default {
  async fetch(request: Request, env: Bindings): Promise<Response> {
    const asked = new URL(request.url);
    const timeoutMs = Number(asked.searchParams.get("timeoutMs") ?? "2000");

    // A limit a Worker may not give is refused before anything is opened, so this one
    // never reaches a connection.
    if (asked.pathname === "/too-long") {
      try {
        await openPostgres<Tables>({
          ...usersOf(env),
          timeoutMs,
          runtime: "worker",
          withoutCustomer: ["note_of_worker"],
        });
        return said({ opened: true });
      } catch (error) {
        return said(readable(error));
      }
    }

    const of = await storeOf(env, timeoutMs);

    // No context at all: this is `may()` and the check at the start. It opens a
    // connection of its own and closes it before it answers.
    //
    // A table of the framework, because that is what this database is: the store lends
    // the credential `framework` here, and asking it for a table of the project would be
    // refused — by Postgres, and before that by the start, which reads what that user can
    // reach and stops a service whose second user has the run of the place.
    if (asked.pathname === "/no-context") {
      const rows = await of.database.run(
        of.database.query.selectFrom("framework_customer_access").select("customer_ref").limit(1),
      );
      return said({ rows: rows.length, stores: made });
    }

    if (asked.pathname === "/health") {
      const first = of.health[0];
      return said({ status: await first?.run(AbortSignal.timeout(5000)), stores: made });
    }

    // The one path that keeps the context between requests, which is how a connection
    // outlives the request that opened it. It is what a Worker may not do.
    const keeping = asked.searchParams.get("keep") === "yes";
    const context = keeping ? (kept ??= contextOf("kept")) : contextOf(asked.pathname.slice(1));
    const database = of.inContext(context);

    try {
      if (asked.pathname === "/one") {
        const rows = await database.run(
          database.query.selectFrom("note_of_worker").select("id").limit(1),
        );
        return said({ rows: rows.length, stores: made });
      }

      if (asked.pathname === "/both") {
        // Two at the same time, in one context. They share the connection, so the
        // second waits for the first, and the proxy sees one connection and not two.
        const at = Date.now();
        await Promise.all([
          database.run(database.query.selectFrom("note_of_worker").select("id").limit(1)),
          database.run(database.query.selectFrom("note_of_worker").select("id").limit(1)),
        ]);
        return said({ tookMs: Date.now() - at, stores: made });
      }

      if (asked.pathname === "/outer-in-transaction") {
        // The mistake this is here for: inside a transaction, the project writes with
        // the client of the outside. In a Worker that query waits for the connection
        // the transaction is holding, so it waits for itself.
        // Kept apart from the awaiting: when the transaction is undone by its limit,
        // the query that was waiting is refused a moment later, and the answer has to
        // carry what it was refused with and not what it had not yet become.
        let waiting: Promise<Record<string, unknown>> | undefined;
        const outcome = await database
          .transaction(async (tx) => {
            await tx.run(
              tx.query
                .insertInto("note_of_worker")
                .values({ id: "inside", text: "written by the transaction" }),
            );
            waiting = database
              .run(
                database.query
                  .insertInto("note_of_worker")
                  .values({ id: "outside", text: "written around the transaction" }),
              )
              .then(() => ({ ran: true }), readable);
            await waiting;
            return "the transaction ended";
          })
          .then(
            (ended: string) => ({ ended }),
            (error: unknown) => readable(error),
          );
        const inside = waiting === undefined ? { ran: false } : await waiting;
        return said({ outcome, inside });
      }

      if (asked.pathname === "/fails") {
        await database
          .transaction(async (tx) => {
            await tx.run(
              tx.query.insertInto("note_of_worker").values({ id: "half", text: "half written" }),
            );
            throw new Error("the route failed after the write");
          })
          .catch(() => undefined);
        return said({ failed: true });
      }

      return said({ unknown: asked.pathname });
    } catch (error) {
      // Nothing leaves this handler unanswered. A request the runtime already gave up
      // on — the one that keeps the connection — would otherwise reject with nobody
      // left to hear it, and an unheard rejection is noise in every other test.
      return said(readable(error));
    } finally {
      if (!keeping) await endContext(context);
    }
  },
};
