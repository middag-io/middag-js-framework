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
  /** One for each user this store was given, the user of the routes first. */
  readonly users: readonly Attributes[];
  readonly loose: readonly LooseRole[];
  readonly relations: readonly Relation[];
  readonly policies: readonly Policy[];
  readonly references: readonly Reference[];
  readonly functions: readonly DefinerFunction[];
  /**
   * What the user of the framework's own tables can reach, read as that user.
   *
   * `middag-io/middag-js-framework#18` gives it one job — the tables of the framework, of
   * every customer — and says in the same breath what it must not have: "Permission denied
   * in those of the project". Nothing held it to that, and nothing could have: what a role
   * may read is a question only that role can answer about itself. So it is asked, and a
   * table of the project it can reach is a second user with the run of the place, which is
   * the first barrier gone rather than the second.
   *
   * Absent where there is no second user, which is `same_user`. Its name travels with
   * its reading, and is not looked up beside it: the two are one answer, and a name read
   * from somewhere else is a name that can be of somebody else.
   */
  readonly frameworkUser?:
    { readonly name: string; readonly reaches: readonly Relation[] } | undefined;
}

/** One way of asking the database something, which is all the start needs of a client. */
export type Ask = <Row>(sql: string) => Promise<readonly Row[]>;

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
  ofEachUser: readonly Ask[],
  ofTheService: Ask,
  ofTheFrameworkUser?: Ask,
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
    ...(ofTheFrameworkUser === undefined
      ? {}
      : {
          frameworkUser: {
            name: ((await ofTheFrameworkUser<Attributes>(ABOUT_THE_USER))[0] as Attributes).user,
            reaches: await ofTheFrameworkUser<Relation>(THE_RELATIONS),
          },
        }),
  };
}

/** A table of the framework, told by the one prefix every one of them carries. */
function ofTheFramework(name: string): boolean {
  return name.slice(name.lastIndexOf(".") + 1).startsWith("framework_");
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
  const each = users.flatMap((who) =>
    whatIsWrongWith(who, mode, others).map((found: UserFinding) => ({
      code: "database_user_unsafe",
      about: found.user,
      says: found.says,
    })),
  );

  // Two users that turn out to be one.
  //
  // `middag-io/middag-js-framework#18` asks for this by name, and it is not a thing the
  // attributes of either one can show: both may be perfectly ordinary, and the hole is
  // that there is only one of them. A store given the same address twice says
  // `users_apart` and has none, which is the kind of answer that reads right in a health
  // check and in a log for as long as nobody looks.
  const names = users.map((who) => who.user);
  const together =
    mode === "users_apart" && names.length > 1 && new Set(names).size !== names.length
      ? [
          {
            code: "database_user_unsafe",
            about: names[0] as string,
            says:
              "is also the user of the tables of the framework, and this store says its " +
              "users are apart: one credential written twice is one barrier, not two",
          },
        ]
      : [];

  return [...each, ...together];
}

/**
 * Tables of the project the user of the framework's own tables can read.
 *
 * That user is read **before** the customer of a request is known, which is the whole of
 * what it is for. A project table within its reach is a way to every customer's rows that
 * does not go through the filter and does not go through a policy either.
 */
function whatTheFrameworkUserReaches(read: WhatTheStartRead, mode: Mode): readonly StartFinding[] {
  if (mode !== "users_apart" || read.frameworkUser === undefined) return [];
  const { name, reaches } = read.frameworkUser;
  return reaches
    .filter((one) => one.readable && !one.ofAnExtension && !ofTheFramework(one.name))
    .map((one) => ({
      code: "database_user_unsafe",
      about: name,
      says:
        `reaches ${one.name}, which is a table of the project: that user is read before ` +
        "anybody knows the customer, so what it reaches it reaches for every customer",
    }));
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
    ...whatTheFrameworkUserReaches(read, mode),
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
