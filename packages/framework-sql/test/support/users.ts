/**
 * The users a store is opened with, for a test that is not about them.
 *
 * It is here and not beside the other helpers of Postgres because the Workers runtime
 * loads this too, and that file speaks to `pg`, which does not load there.
 */
import { secret } from "@middag-io/framework";
import type { Secret } from "@middag-io/framework";

/**
 * The three users of a store, each at its own address.
 *
 * Three credentials and not one, because that is `users_apart` — the shape
 * `middag-io/middag-js-framework#18` asks for, and the only one where `across()` exists at
 * all. **And three addresses and not one**: the start reads the catalogue before it serves
 * anything, and one credential written three times is one barrier wearing the name of
 * two, which it now says so by name.
 */
export function theThreeUsers(where: { app: string; framework: string; across: string }): {
  app: Secret;
  framework: Secret;
  across: Secret;
} {
  return {
    app: secret(where.app),
    framework: secret(where.framework),
    across: secret(where.across),
  };
}
