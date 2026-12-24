/**
 * The Worker of the proof: closed routes, behind a key, over a store opened from the
 * packages **as they were published**.
 *
 * Every import here resolves in the folder the packed files were installed into, and
 * nowhere else. `proof/` is not a workspace of this repository on purpose: there is no
 * `node_modules/@middag-io/framework-sql` linked to `packages/framework-sql` for these
 * names to resolve against, so a green answer from this Worker is an answer about the
 * tarball. See `proof/hyperdrive/README.md`.
 */
import { createContext, createLogger, secret } from "@middag-io/framework";
import type { Context } from "@middag-io/framework";
import { openPostgres } from "@middag-io/framework-sql";
import type { PostgresDatabase, Store } from "@middag-io/framework-sql";
import { allHeld, checked, notHere } from "@middag-io/framework-sql/testing";
import type { Checked, Seen } from "@middag-io/framework-sql/testing";

/** The tables of `proof/hyperdrive/migrations`, which the suites of the package work on. */
interface Tables {
  memo: { id: string; customer_ref: string; text: string };
  memo_tag: { id: string; customer_ref: string; memo_id: string };
  catalogue: { id: string; name: string };
}

interface Hyperdrive {
  readonly connectionString: string;
}

interface Bindings {
  /** The key that closes every route. It is given to `up` and never written down. */
  readonly PROOF_KEY: string;
  /** The prefix of this run, which is in the name of everything it made. */
  readonly PROOF_PREFIX: string;
  /** The user of the routes, which never leaves its customer. */
  readonly DB_APP: Hyperdrive;
  /** The user of the tables of the framework. */
  readonly DB_FRAMEWORK: Hyperdrive;
}

/** The customer every row of this proof belongs to. Invented, and in the data and nowhere else. */
const CUSTOMER = "a-customer-that-does-not-exist";

/** How long a query of the proof may take. Hyperdrive gives a query sixty seconds. */
const LONGEST_MS = 20_000;

/** A context of the customer above, with a log nothing reads back here. */
function aContext(requestId: string): Context {
  return createContext({
    requestId,
    origin: "job",
    log: createLogger(),
    customerRef: CUSTOMER,
    actor: { type: "system", id: "the-proof" },
  });
}

/** One store for each request: a connection kept from another one cannot be counted on. */
async function storeHere(env: Bindings): Promise<Store<Tables, PostgresDatabase<Tables>>> {
  return openPostgres<Tables>({
    app: secret(env.DB_APP.connectionString),
    framework: secret(env.DB_FRAMEWORK.connectionString),
    timeoutMs: LONGEST_MS,
    withoutCustomer: ["catalogue"],
    runtime: "worker",
  });
}

/**
 * What this Worker can answer about the packages, and what it cannot answer yet.
 *
 * The two suites the package publishes — `theFilterByCustomer` and `theSecondBarrier` —
 * both reach the database through `customers.across()`, which is the one door in the
 * `Store` that takes plain SQL and reads every customer. On a database built the way the
 * `README.md` says, the user behind that door has `connect` and nothing else:
 * `framework_protect` grants to the user of the service alone, and `force row level
 * security` leaves a user with no policy of its own seeing nothing. Measured, on a
 * database made by `users.sql` and the migrations: `permission denied for table memo`,
 * for a read and for a write.
 *
 * So they are not run, and they are not green either: `notHere` says which door is shut
 * and why, and a run that has to prove something refuses to call that a proof.
 */
function whatIsNotAnswered(): Checked[] {
  return [
    notHere(
      "the suite of the filter by customer, from the published package",
      "customers.across() has no rights on a protected table, so the suite cannot read the rows " +
        "it has to read. middag-io/middag-js-framework#17 or #18 give the across user what it needs",
    ),
    notHere(
      "the suite of the second barrier, from the published package",
      "the same door: the suite is plain SQL over the catalogue, and the Store takes plain SQL " +
        "only through customers.across()",
    ),
  ];
}

/** What the Worker does answer: the packages it imports are the ones that were installed. */
async function suitesHere(env: Bindings): Promise<Seen> {
  const seen: Checked[] = [];

  const store = await storeHere(env);
  seen.push(
    checked(
      "the store opens through Hyperdrive, from the packed package",
      store.barrier === "users_apart",
      `the barrier is ${store.barrier}`,
    ),
  );

  const database = store.customers.for(aContext("proof-suites"));
  const read = await database.run(database.query.selectFrom("catalogue").selectAll());
  seen.push(
    checked(
      "a table that belongs to no customer is read through the filter",
      read.length === 1,
      `${read.length} row(s) of catalogue`,
    ),
  );

  // Written here and read back here: a case that read an empty table would hold for
  // having seen nothing, which is the way this kind of case usually rots.
  const id = `suite-${Date.now()}`;
  await database.run(database.query.insertInto("memo").values({ id, text: "a note of the proof" }));
  const mine = await database.run(
    database.query.selectFrom("memo").select(["id", "customer_ref"]).where("id", "=", id),
  );
  seen.push(
    checked(
      "the row this request wrote carries the customer nobody gave it, and is read back",
      mine.length === 1 && mine[0]?.customer_ref === CUSTOMER,
      `${mine.length} row(s), of ${[...new Set(mine.map((row) => row.customer_ref))].join(", ") || "nobody"}`,
    ),
  );

  return [...seen, ...whatIsNotAnswered()];
}

/** A hundred of one thing, each timed on its own, inside the Worker. */
async function timing(times: number, one: (at: number) => Promise<void>): Promise<number[]> {
  const samples: number[] = [];
  for (let at = 0; at < times; at += 1) {
    const started = Date.now();
    await one(at);
    samples.push(Date.now() - started);
  }
  return samples;
}

/**
 * The times of `middag-io/middag-js-framework#27`: a hundred reads and a hundred writes,
 * each through the transaction, measured where the work happens and not from the machine
 * that asked. The Worker near the database and far from it is the same route, run twice.
 */
async function measureHere(env: Bindings, times: number): Promise<Record<string, number[]>> {
  const store = await storeHere(env);
  const database = store.customers.for(aContext("proof-measure"));
  const at = Date.now();

  const writes = await timing(times, async (which) => {
    await database.run(
      database.query
        .insertInto("memo")
        .values({ id: `m-${at}-${which}`, text: "a note of the proof" }),
    );
  });
  const reads = await timing(times, async (which) => {
    await database.run(
      database.query.selectFrom("memo").selectAll().where("id", "=", `m-${at}-${which}`),
    );
  });

  return { reads, writes };
}

export default {
  async fetch(request: Request, env: Bindings): Promise<Response> {
    const given = request.headers.get("authorization");
    if (given !== `Bearer ${env.PROOF_KEY}`) {
      // Nothing of the key, and nothing of what was sent, goes into the answer.
      return Response.json({ error: "closed" }, { status: 401 });
    }

    const { pathname, searchParams } = new URL(request.url);

    try {
      // What the hundred in a row of `up` ask for: the cheapest answer there is, so that
      // what it measures is whether the key has reached this place yet.
      if (pathname === "/ready") return new Response(null, { status: 204 });

      if (pathname === "/what") return Response.json({ prefix: env.PROOF_PREFIX });

      if (pathname === "/suites") {
        const seen = await suitesHere(env);
        return Response.json({ seen, held: allHeld(seen) });
      }

      if (pathname === "/measure") {
        const times = Number(searchParams.get("times") ?? "100");
        return Response.json(await measureHere(env, times));
      }
    } catch (problem) {
      // A route that threw says so with its message and never with its cause: a cause
      // carries the address, and an address carries a password.
      const says = problem instanceof Error ? problem.message : String(problem);
      return Response.json({ error: says }, { status: 500 });
    }

    return Response.json({ error: "no such route" }, { status: 404 });
  },
};
