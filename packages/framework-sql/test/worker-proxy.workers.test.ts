/**
 * The harness, proved in the runtime it was made for.
 *
 * The tests of `middag-io/middag-js-framework#26` run in the Workers runtime, reach
 * Postgres through a Hyperdrive binding, and have to be able to say what the client
 * sent and to make the connection fall. None of that is worth anything if it only
 * works from Node.js, so it is shown here through the binding itself.
 *
 * The client of `middag-io/middag-js-framework#13` is not here yet: this drives `pg`
 * by hand, which is what that client will drive underneath.
 *
 * **The socket is given to `pg` and not left for it to find.** Under the loader of the
 * test plugin, the `require("pg-cloudflare")` inside `pg` resolves to the empty file of
 * that package instead of to the one the `workerd` condition names, and `new Client()`
 * throws `CloudflareSocket is not a constructor`. Measured; `resolve.conditions`,
 * `ssr.resolve.conditions`, `ssr.resolve.externalConditions` and an alias change
 * nothing. The client of the package will do the same, by a decision of its own:
 * `pg-cloudflare` becomes a dependency of `@middag-io/framework-sql`, at the range `pg`
 * itself asks for, and the import lives in the branch that runs in a Worker. That lands
 * with the Postgres client, in `middag-io/middag-js-framework#13`.
 */
import { env } from "cloudflare:test";
import { Client } from "pg";
import { beforeEach, describe, expect, test } from "vitest";
import { verdictOn, whyItFailed } from "./support/needs.js";
import { CONTROL } from "./support/where.js";
import type { Fault } from "./support/proxy.js";
import type { Finding } from "./support/session.js";
import type { Sent } from "./support/wire.js";

// The socket of the runtime, taken by an import of its own. Its package says what it
// exports only under the `workerd` condition, which the types of this repository do not
// read, so the shape is said here.
const { CloudflareSocket } = (await import("pg-cloudflare")) as unknown as {
  CloudflareSocket: new (ssl: boolean) => never;
};

const bindings = env as unknown as Record<string, { connectionString: string }>;

// `process.env` of the host is not read inside a Worker, so the config says both.
const said = env as unknown as { HAS_DATABASE?: boolean; IN_CI?: boolean };
const verdict = verdictOn(said.HAS_DATABASE === true, said.IN_CI === true);

interface Seen {
  readonly statements: readonly Sent[];
  readonly findings: readonly Finding[];
  readonly counted: { readonly opened: number; readonly closed: number };
}

async function seen(): Promise<Seen> {
  return (await (await fetch(`${CONTROL}/seen`)).json()) as Seen;
}

async function breakOn(fault: Fault): Promise<void> {
  await fetch(`${CONTROL}/break`, { method: "POST", body: JSON.stringify(fault) });
}

async function forget(): Promise<void> {
  await fetch(`${CONTROL}/forget`, { method: "POST" });
}

/** A client of the binding, with the socket of the runtime given to it. */
function clientOf(binding: string): { client: Client; emitted: string[] } {
  const client = new Client({
    connectionString: bindings[binding]!.connectionString,
    stream: () => new CloudflareSocket(false),
  });
  const emitted: string[] = [];
  client.on("error", (error: Error) => emitted.push(error.message));
  return { client, emitted };
}

interface Answered {
  readonly said: string;
  readonly name?: string | undefined;
  readonly code?: string | undefined;
}

/** Asks one thing of the database and says how it went, whichever way it went. */
async function ask(binding: string, statement: string): Promise<Answered> {
  const { client } = clientOf(binding);
  try {
    await client.connect();
    await client.query(statement);
    return { said: "it answered" };
  } catch (error) {
    const seenError = error as Error & { code?: string };
    return { said: seenError.message, name: seenError.constructor.name, code: seenError.code };
  } finally {
    await client.end().catch(() => undefined);
  }
}

// `middag-io/middag-js-framework#13`: the suite runs on a real Postgres and never on a
// double. With no address, this file is skipped by name.
// The job of CI gives the address, so a run there with none is the workflow out of step
// with the tests. It is asked here, and not where the proxy is started, because a job
// that runs another package alone has no database and is not wrong.
test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

// Skipped and not failed when there is no database: the line above is the one that
// says whether that was allowed, and one failure is easier to read than seven.
describe.skipIf(verdict !== "run")("the harness, through a Hyperdrive binding", () => {
  beforeEach(async () => {
    await forget();
  });

  test("a query goes through the binding and the proxy reads it", async () => {
    expect(await ask("DB", "select 1 as one")).toEqual({ said: "it answered" });
    const after = await seen();
    expect(after.statements.map((one) => one.statement)).toContain("select 1 as one");
    expect(after.counted.opened).toBe(1);
  });

  test("what belongs to a session is seen, and the database still answers it", async () => {
    expect(await ask("DB", "set work_mem = '1MB'")).toEqual({ said: "it answered" });
    const after = await seen();
    expect(after.findings.map((one) => one.reason)).toEqual([
      "a setting with no `local` stays on the connection after the request",
    ]);
  });

  test("a connection that falls with a frame of 08006 gives the code to the client", async () => {
    await breakOn({ onStatement: "^select", how: "frame" });
    const answered = await ask("DB", "select 1");
    expect(answered.name).toBe("DatabaseError");
    expect(answered.code).toBe("08006");
  });

  test("a connection that is cut gives no code at all", async () => {
    await breakOn({ onStatement: "^select", how: "cut" });
    const answered = await ask("DB", "select 1");
    expect(answered.code).toBeUndefined();
    expect(answered.said).toBe("Connection terminated unexpectedly");
  });

  test("the straight binding answers and the proxy sees none of it", async () => {
    expect(await ask("DB_STRAIGHT", "select 1")).toEqual({ said: "it answered" });
    expect((await seen()).statements).toEqual([]);
  });

  test("a clean end still leaves one error on the client, and it is not of the database", async () => {
    const { client, emitted } = clientOf("DB_STRAIGHT");
    await client.connect();
    await client.query("select 1");
    expect(emitted).toEqual([]);
    await client.end();
    await new Promise((ok) => setTimeout(ok, 50));
    // It is the socket being closed under a read that was already waiting, and it
    // arrives after `end()` answered. A client with no listener on it ends the process.
    expect(emitted).toEqual(["This socket has been closed."]);
  });
});
