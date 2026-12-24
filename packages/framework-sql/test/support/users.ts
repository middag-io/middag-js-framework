/**
 * The users a store is opened with, for a test that is not about them.
 *
 * It is here and not beside the other helpers of Postgres because the Workers runtime
 * loads this too, and that file speaks to `pg`, which does not load there.
 */
import { secret } from "@middag-io/framework";
import type { Secret } from "@middag-io/framework";

/**
 * The three users of a store, all of them the one address a test was given.
 *
 * Three credentials and not one, because that is `users_apart` — the shape
 * `middag-io/middag-js-framework#18` asks for, and the only one where `across()` exists at
 * all. They point at the same place because a test that is not about the users has no
 * second place to point them at; what it is testing is the filter, or the clock, or the
 * client, and those do not care whose address it is.
 *
 * A test that **is** about the users says the three itself, with three real ones.
 */
export function asOneUser(address: string): { app: Secret; framework: Secret; across: Secret } {
  return { app: secret(address), framework: secret(address), across: secret(address) };
}
