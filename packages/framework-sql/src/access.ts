/**
 * Who may act for which customer, asked before the context exists.
 *
 * The customer of a request is what this decides, so there is no customer yet when it is
 * asked: it reads with the user `framework` and never with `app`, and the table it reads
 * is one `app` may not write. A route that could write there would be a route that can
 * give itself a customer it has none of.
 *
 * **No answer means no.** `may()` is false for a row that is not there, for one that has
 * ended, and for an actor with no id. What it never does is turn a failure of the database
 * into `false`: a database that is down is not a person without access, and answering
 * `false` there would lock everybody out quietly and call it a refusal.
 *
 * **Nothing is held.** Taking access away has to be worth something in the next request,
 * and a cache measured in seconds is a window in which a person who was just removed still
 * acts. The cost is one small read on a primary key.
 */
import { AppError } from "@middag-io/framework";
import type { Actor, Context } from "@middag-io/framework";

/** How a statement is sent, so that this file does not care which user sends it. */
export type Ask = (
  sql: string,
  parameters: readonly unknown[],
) => Promise<readonly Record<string, unknown>[]>;

/** Asked before the context is created. No answer is a refusal. */
export interface CustomerAccess {
  may(actor: Actor, customerRef: string): Promise<boolean>;
  list(actor: Actor): Promise<readonly string[]>;
}

/** What writes it. The permission of whoever grants belongs to the route, not to here. */
export interface CustomerAccessAdmin {
  grant(actor: Actor, customerRef: string, context: Context, until?: Date): Promise<void>;
  revoke(actor: Actor, customerRef: string, context: Context): Promise<boolean>;
}

/**
 * The most customers one person may be told about at once.
 *
 * Above it the answer is a refusal and never a part of the list. A list cut short reads
 * exactly like a complete one, so a screen would show nine hundred of a thousand customers
 * and nobody would know which hundred were missing.
 */
const AT_MOST = 1_000;

/** An actor nobody can tell apart is nobody. */
function named(actor: Actor): boolean {
  return actor.id !== "";
}

export function customerAccessOn(ask: Ask, now: () => Date = () => new Date()): CustomerAccess {
  return {
    async may(actor: Actor, customerRef: string): Promise<boolean> {
      if (!named(actor) || customerRef === "") return false;
      const rows = await ask(
        "select 1 from framework_customer_access" +
          " where actor_type = $1 and actor_id = $2 and customer_ref = $3" +
          " and (until is null or until > $4)",
        [actor.type, actor.id, customerRef, now()],
      );
      return rows.length > 0;
    },

    async list(actor: Actor): Promise<readonly string[]> {
      if (!named(actor)) return [];
      // One more than the limit, so that too many is told apart from exactly enough
      // without counting the table.
      const rows = await ask(
        "select customer_ref from framework_customer_access" +
          " where actor_type = $1 and actor_id = $2 and (until is null or until > $3)" +
          " order by customer_ref limit $4",
        [actor.type, actor.id, now(), AT_MOST + 1],
      );
      if (rows.length > AT_MOST) {
        throw new AppError({
          kind: "unsupported",
          code: "access_list_too_long",
          message: `One actor is told about at most ${AT_MOST} customers at a time.`,
        });
      }
      return rows.map((one) => String(one["customer_ref"]));
    },
  };
}

/** Whoever is doing it, which the log needs and which a context without an actor has not. */
function doneBy(context: Context): Actor {
  const actor = context.actor;
  if (actor === null) {
    throw new AppError({
      kind: "invalid",
      code: "access_person_missing",
      message: "Granting or revoking access is done by somebody, and this context has nobody.",
    });
  }
  return actor;
}

export function customerAccessAdminOn(ask: Ask): CustomerAccessAdmin {
  return {
    async grant(actor: Actor, customerRef: string, context: Context, until?: Date): Promise<void> {
      const by = doneBy(context);
      await ask(
        "insert into framework_customer_access (actor_type, actor_id, customer_ref, until)" +
          " values ($1, $2, $3, $4)" +
          " on conflict (actor_type, actor_id, customer_ref) do update set until = excluded.until",
        [actor.type, actor.id, customerRef, until ?? null],
      );
      context.log.log("info", "customer_access_granted", {
        actorType: actor.type,
        actorId: actor.id,
        customerRef,
        until: until?.toISOString() ?? null,
        byType: by.type,
        byId: by.id,
      });
    },

    async revoke(actor: Actor, customerRef: string, context: Context): Promise<boolean> {
      const by = doneBy(context);
      const rows = await ask(
        "delete from framework_customer_access" +
          " where actor_type = $1 and actor_id = $2 and customer_ref = $3 returning 1",
        [actor.type, actor.id, customerRef],
      );
      const went = rows.length > 0;
      context.log.log("info", "customer_access_revoked", {
        actorType: actor.type,
        actorId: actor.id,
        customerRef,
        went,
        byType: by.type,
        byId: by.id,
      });
      return went;
    },
  };
}
