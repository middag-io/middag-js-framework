/**
 * What a store reads before it serves anything, and why it refuses to start.
 *
 * Two lists meet here. `users.ts` reads the **roles**: a superuser, a `BYPASSRLS`, an owner
 * of the database, a membership that reaches every table. `protection.ts` reads the
 * **tables**: row-level security that is off, a policy this framework did not write, a key
 * between two customers that does not carry the customer, a function that runs as its owner.
 *
 * Either one of them alone is the whole barrier gone, so they are one answer and not two:
 * a deploy that has findings of both kinds wants to see both, and fixing one to meet the
 * other is how a morning goes.
 */
import { AppError } from "@middag-io/framework";
import { ABOUT_THE_USER, whatIsWrongWith } from "./users.js";
import type { Attributes, Finding as UserFinding, Mode } from "./users.js";
import {
  THE_DEFINER_FUNCTIONS,
  THE_POLICIES,
  THE_REFERENCES,
  THE_RELATIONS,
  whatIsWrongWithTheDatabase,
} from "./protection.js";
import type { Accepted, DefinerFunction, Policy, Reference, Relation } from "./protection.js";

/**
 * The roles of the database that reach past the policies, so that a membership in one of
 * them can be seen for what it is. Read once, as the user of the service: a role it cannot
 * see is a role it does not belong to.
 */
export const THE_LOOSE_ROLES = `
  select rolname as name, rolsuper as superuser
    from pg_roles
   where rolsuper or rolbypassrls or rolreplication
   order by 1
`;

/** One of those roles, as the catalogue has it. */
export interface LooseRole {
  readonly name: string;
  readonly superuser: boolean;
}

/** Everything the start read, from the roles and from the tables. */
export interface WhatTheStartRead {
  /** One for each user this store was given. */
  readonly users: readonly Attributes[];
  readonly loose: readonly LooseRole[];
  readonly relations: readonly Relation[];
  readonly policies: readonly Policy[];
  readonly references: readonly Reference[];
  readonly functions: readonly DefinerFunction[];
}

/**
 * Everything the start has to ask, in the order it asks it.
 *
 * `ask` is given and not a client, for the reason the suites take one: the same questions
 * are asked where there is a driver and where there is only a binding. Each user is asked
 * about **itself**, over its own connection — what a role may do is a question only that
 * role can answer about itself without guessing — and the catalogue of tables is read as
 * the user of the service, because the question is what **it** can reach.
 */
export async function whatTheStartReads(
  ofEachUser: readonly (<Row>(sql: string) => Promise<readonly Row[]>)[],
  ofTheService: <Row>(sql: string) => Promise<readonly Row[]>,
): Promise<WhatTheStartRead> {
  const users = await Promise.all(
    ofEachUser.map(async (ask) => (await ask<Attributes>(ABOUT_THE_USER))[0] as Attributes),
  );
  return {
    users,
    loose: await ofTheService<LooseRole>(THE_LOOSE_ROLES),
    relations: await ofTheService<Relation>(THE_RELATIONS),
    policies: await ofTheService<Policy>(THE_POLICIES),
    references: await ofTheService<Reference>(THE_REFERENCES),
    functions: await ofTheService<DefinerFunction>(THE_DEFINER_FUNCTIONS),
  };
}

/** One thing that stops the start, said so that a person can act on it. */
export interface StartFinding {
  readonly code: string;
  /** The user or the tables it is about, named. */
  readonly about: string;
  readonly says: string;
}

function ofTheUsers(
  users: readonly Attributes[],
  loose: readonly LooseRole[],
  mode: Mode,
): readonly StartFinding[] {
  const others = {
    superusers: loose.filter((one) => one.superuser).map((one) => one.name),
    loose: loose.filter((one) => !one.superuser).map((one) => one.name),
  };
  return users.flatMap((who) =>
    whatIsWrongWith(who, mode, others).map((found: UserFinding) => ({
      code: "database_user_unsafe",
      about: found.user,
      says: found.says,
    })),
  );
}

/**
 * Everything that stops this store from starting, in the order it is worth reading: the
 * users first, because a user that reaches past the policies makes every finding about a
 * table beside the point.
 */
export function whatStopsTheStart(
  read: WhatTheStartRead,
  mode: Mode,
  accepted: Accepted,
): readonly StartFinding[] {
  return [
    ...ofTheUsers(read.users, read.loose, mode),
    ...whatIsWrongWithTheDatabase(read, accepted).flatMap((found) =>
      found.names.map((about) => ({ code: found.code, about, says: found.says })),
    ),
  ];
}

/**
 * The refusal. It carries **every** finding, because a deploy that has three of them wants
 * to see three and not to fix one and meet the next, and it names no address: the message
 * of this one is read in a log and in the answer of a Worker.
 */
export function refuseTheStart(found: readonly [StartFinding, ...StartFinding[]]): AppError {
  const lines = found.map((one) => `  ${one.code}: ${one.about} — ${one.says}`);
  return new AppError({
    kind: "not_configured",
    // The first of them. A refusal with nothing to refuse is not something this answers,
    // and the type says so.
    code: found[0].code,
    message:
      `This database is not one this store may serve from:\n${lines.join("\n")}\n` +
      "Each of these is a way past the barrier between customers.",
  });
}
