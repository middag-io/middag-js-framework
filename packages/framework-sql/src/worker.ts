/**
 * Postgres from a Worker, through Hyperdrive.
 *
 * A Worker has no pool of its own: a connection opened by one request cannot be counted
 * on in the next one. In the local runtime the next request waits until its limit; on
 * Cloudflare it has answered, and nothing promises that it will. Hyperdrive keeps the
 * connections near the database, so a Worker opens one for each request at a low cost.
 *
 * What is given to the client is the address of a binding and never the address of the
 * database: `env.DB.connectionString` is Hyperdrive's own, and the real one is never
 * handed to the Worker.
 */
import { AppError } from "@middag-io/framework";
import { Client } from "pg";
import type { Closes } from "./lending.js";

/**
 * The longest a transaction may be given in a Worker.
 *
 * Hyperdrive gives a query sixty seconds, so ours has to end first: a limit of ours
 * that could outlast it would hand the deciding to somebody else, and what came back
 * would be a connection that fell rather than a transaction that was undone. In the
 * trial of 2026-12-22 a query of sixty-five seconds ended well, so nobody counts on
 * Hyperdrive to stop one either.
 */
export const LONGEST_MS = 55_000;

/**
 * Whether this is the Workers runtime. The tests force each form by themselves.
 *
 * `navigator` is there in both runtimes this package runs in — Node.js has had one
 * since 21 — so there is no guard around it: a guard nothing can reach is not safety,
 * it is an unchecked claim.
 */
export function inWorker(): boolean {
  return globalThis.navigator.userAgent === "Cloudflare-Workers";
}

/** Refused before anything is opened, because a limit that cannot hold is not a limit. */
export function refuseLongLimit(timeoutMs: number): void {
  if (timeoutMs <= LONGEST_MS) return;
  throw new AppError({
    kind: "invalid",
    code: "database_timeout_too_long",
    message:
      `In a Worker, timeoutMs is at most ${LONGEST_MS}: Hyperdrive gives a query sixty ` +
      "seconds, and the limit of the transaction has to end first.",
    fields: ["timeoutMs"],
  });
}

/**
 * One connection to Postgres, through the binding.
 *
 * The socket is given to `pg` instead of left for it to find. `pg` looks for its own in
 * `pg-cloudflare`, by a `require` that a bundler resolves by the condition `workerd`;
 * under the loader of the tests that same `require` lands on the empty file of that
 * package and `new Client()` throws. Naming it here is one import to read instead of a
 * resolution to trust, and it is the same class either way.
 *
 * The import is inside this function, and not at the top of the file, because
 * `pg-cloudflare` answers an empty module outside the Workers runtime: Node.js must
 * never reach this path.
 */
export async function openThroughHyperdrive(address: string): Promise<Closes> {
  const { CloudflareSocket } = (await import("pg-cloudflare")) as unknown as {
    CloudflareSocket: new (ssl: boolean) => never;
  };
  const ssl = new URL(address).searchParams.get("sslmode") === "require";
  const client = new Client({ connectionString: address, stream: () => new CloudflareSocket(ssl) });
  // Every connection carries one: a socket that falls emits `error` on the client, and
  // one that nobody listens to ends the process. A clean `end()` emits one too — the
  // read that was already waiting is cut by the close — and that one says nothing about
  // the work, so it is heard and dropped here rather than read as a failure.
  client.on("error", () => undefined);
  await client.connect();
  return client as unknown as Closes;
}
