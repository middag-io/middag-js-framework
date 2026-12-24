/**
 * What the catalogue says about the second barrier, read once when a store opens.
 *
 * The filter protects the queries that go through it. This reads the database itself and
 * refuses to start when the barrier behind the filter is not there, because every one of
 * these is born in a migration that looked harmless and none of them shows up in a test
 * that reads its own customer's rows.
 *
 * The attributes of the **user** are read by `users.ts`; this reads the **tables**, the
 * policies, the keys, the functions and the views. The two lists join at the start.
 */
import { AppError } from "@middag-io/framework";

/**
 * The tables of this framework that belong to no customer, which a project does not have
 * to name in `withoutCustomer`: they are not its tables and it did not make them.
 *
 * They are listed one by one and not by the shape of the name. Letting through everything
 * called `framework_*` would hand a project a way to put a table of its own past this
 * check by naming it well, which is the kind of exception nobody reads twice.
 *
 * `framework_customer_access` is **not** here. It is read by the user `framework` and
 * never by `app`, and what `app` may do with it is said by `framework_internal` in
 * `middag-io/middag-js-framework#18`; until that lands it has no policy, and a service
 * whose user can read it is a service this refuses to start, which is what #19 expects.
 */
const OURS_WITHOUT_CUSTOMER = ["framework_environment", "framework_setting", "framework_migration"];

/** The part after the schema, which is how the list above names one. */
function bareName(name: string): string {
  return name.slice(name.lastIndexOf(".") + 1);
}

/** What the project said it knows about. */
export interface Accepted {
  /** Tables of the project that belong to no customer, such as the currencies. */
  readonly withoutCustomer: readonly string[];
  /** Functions `security definer` the project has read and accepts, with their schema. */
  readonly definerFunctions: readonly string[];
}

/**
 * The policy this framework writes, as **Postgres gives it back**, which is not as it is
 * written in a migration: `pg_get_expr` prints the parsed tree, with the casts it added.
 * Measured on Postgres 17 against the expression `middag-io/middag-js-framework#17` names.
 * A version of Postgres that prints it differently has to be seen and not guessed, so the
 * text is held here and a test writes the policy and reads it back.
 */
export const THE_POLICY =
  "(customer_ref = NULLIF(current_setting('framework.customer_ref'::text, true), ''::text))";

/** The name the framework gives its own policy. */
export const THE_POLICY_NAME = "framework_customer";

/**
 * The same policy under another name, on a table of the framework.
 *
 * `framework_protect` writes `framework_customer` on a table of the project, and
 * `framework_internal` writes `framework_app` on a table of the framework: the expression
 * is the same, word for word, and the second is named apart because that table carries
 * two more policies beside it, for `framework` and for the owner.
 *
 * It is read here like the first and not taken on its name: a check that knew only
 * `framework_customer` called the framework's own policy a stranger the first time a table
 * of the framework was protected at all, which is exactly what this release fixed.
 */
export const THE_APP_POLICY_NAME = "framework_app";

/** Both names the customer policy goes by, which are one rule. */
const THE_CUSTOMER_POLICIES = [THE_POLICY_NAME, THE_APP_POLICY_NAME];

/**
 * The two policies of the framework that open a table whole, each for one user.
 *
 * `framework_all` is for the user of the framework's own tables, which has to answer which
 * customers there are before anybody knows which one this is. `framework_across` is for
 * the credential of `customers.across()`, which exists so that a query over every customer
 * is a thing somebody holds a separate key for.
 */
const THE_OPEN_POLICIES = ["framework_all", "framework_across"];

/**
 * The other policy of the framework: the one that lets a migration through.
 *
 * `force row level security` holds for the owner, and the owner is who runs the
 * migrations, so without this no migration can write to a table it has just protected —
 * measured, and in both modes. It is made **for one role**, the one that ran
 * `framework_protect`, so with the users apart `app` gains nothing from it. With one user
 * for everything they are the same role, and the `README.md` says that is what the mode
 * costs.
 *
 * It is named here so that it is not read as a policy somebody added: permissive policies
 * add up, and a check that did not know this one would refuse every database the framework
 * itself made.
 */
export const THE_MIGRATION_POLICY_NAME = "framework_one_user";

/** What that policy says, which is checked like the other one and not taken on its name. */
export const THE_MIGRATION_POLICY = "framework_is_migration()";

/** What a relation of the database is, as the start reads it. */
export interface Relation {
  /** `schema.name`, which is how every message here names one. */
  readonly name: string;
  readonly kind: "table" | "partitioned" | "view" | "materialized";
  /** The user may read it. What it cannot read cannot leak through it. */
  readonly readable: boolean;
  readonly rowSecurity: boolean;
  readonly forced: boolean;
  /** The user owns it, or belongs to the role that does, which is the same to Postgres. */
  readonly ownedByTheUser: boolean;
  readonly hasCustomerRef: boolean;
  /** Of a view: it reads as whoever queries it, and not as whoever wrote it. */
  readonly securityInvoker: boolean;
  readonly ofAnExtension: boolean;
}

/** A policy of a table. */
export interface Policy {
  readonly table: string;
  /** `schema.table.policy`, which is how a message names one and how `ofExtensions` reads it. */
  readonly name: string;
  /** The name of the policy alone, which is what says whether this framework wrote it. */
  readonly policyName: string;
  readonly permissive: boolean;
  /** It applies to this user, by name or by `public` or through a role it belongs to. */
  readonly forTheUser: boolean;
  /**
   * It names **this** user, or everybody, and not a role it happens to belong to.
   *
   * The two policies that read every customer — `framework_all` for the user of the
   * framework's own tables, and `framework_across` for `customers.across()` — are made
   * for a user that is meant to read every customer, and are nothing of the kind when
   * they are made for the user of the routes. That is the only thing that tells the two
   * apart, so it is read and not assumed.
   */
  readonly forThisUserByName: boolean;
  readonly using: string | undefined | null;
  readonly check: string | undefined | null;
  readonly ofAnExtension: boolean;
}

/** A foreign key, and whether it carries the customer on both sides. */
export interface Reference {
  readonly name: string;
  readonly from: string;
  readonly to: string;
  readonly bothHaveCustomer: boolean;
  readonly carriesOnThisSide: boolean;
  readonly carriesOnTheOther: boolean;
  readonly ofAnExtension: boolean;
}

/** A function that runs as its owner. */
export interface DefinerFunction {
  readonly name: string;
  readonly ofAnExtension: boolean;
}

/** One thing that is wrong, with the names that say where. */
export interface Finding {
  readonly code:
    | "table_unprotected"
    | "policy_unknown"
    | "reference_without_customer"
    | "function_unprotected"
    | "database_user_unsafe";
  readonly says: string;
  readonly names: readonly string[];
}

/**
 * The statements this file sends, written here so that a test can send the same ones and
 * read what the database really answers rather than what this expected it to.
 */
export const THE_RELATIONS = `
  select n.nspname || '.' || c.relname as name,
         case c.relkind when 'r' then 'table' when 'p' then 'partitioned'
                        when 'v' then 'view' else 'materialized' end as kind,
         has_table_privilege(c.oid, 'select') as readable,
         c.relrowsecurity as "rowSecurity",
         c.relforcerowsecurity as forced,
         pg_has_role(current_user, c.relowner, 'USAGE') as "ownedByTheUser",
         exists (
           select 1 from pg_attribute a
           where a.attrelid = c.oid and a.attname = 'customer_ref'
             and a.attnum > 0 and not a.attisdropped
         ) as "hasCustomerRef",
         coalesce((
           select option_value = 'true' from pg_options_to_table(c.reloptions)
           where option_name = 'security_invoker'
         ), false) as "securityInvoker",
         exists (
           select 1 from pg_depend d
           where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e'
         ) as "ofAnExtension"
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r', 'p', 'v', 'm')
     and n.nspname not in ('pg_catalog', 'information_schema')
     and n.nspname not like 'pg\\_toast%'
   order by 1
`;

export const THE_POLICIES = `
  select n.nspname || '.' || c.relname as "table",
         n.nspname || '.' || c.relname || '.' || p.polname as name,
         p.polname as "policyName",
         p.polpermissive as permissive,
         (p.polroles = '{0}'::oid[] or exists (
            select 1 from pg_roles r
            where r.oid = any(p.polroles) and pg_has_role(current_user, r.oid, 'USAGE')
         )) as "forTheUser",
         (p.polroles = '{0}'::oid[] or exists (
            select 1 from pg_roles r
            where r.oid = any(p.polroles) and r.rolname = current_user
         )) as "forThisUserByName",
         pg_get_expr(p.polqual, p.polrelid) as "using",
         pg_get_expr(p.polwithcheck, p.polrelid) as "check",
         exists (
           select 1 from pg_depend d
           where d.classid = 'pg_policy'::regclass and d.objid = p.oid and d.deptype = 'e'
         ) as "ofAnExtension"
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
   order by 1, 2
`;

export const THE_REFERENCES = `
  select con.conname as name,
         fn.nspname || '.' || f.relname as "from",
         tn.nspname || '.' || t.relname as "to",
         (exists (
            select 1 from pg_attribute a
            where a.attrelid = con.conrelid and a.attname = 'customer_ref'
              and a.attnum > 0 and not a.attisdropped
          ) and exists (
            select 1 from pg_attribute a
            where a.attrelid = con.confrelid and a.attname = 'customer_ref'
              and a.attnum > 0 and not a.attisdropped
          )) as "bothHaveCustomer",
         coalesce((
           select bool_or(a.attname = 'customer_ref') from unnest(con.conkey) as k(n)
           join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.n
         ), false) as "carriesOnThisSide",
         coalesce((
           select bool_or(a.attname = 'customer_ref') from unnest(con.confkey) as k(n)
           join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.n
         ), false) as "carriesOnTheOther",
         exists (
           select 1 from pg_depend d
           where d.classid = 'pg_constraint'::regclass and d.objid = con.oid
             and d.deptype = 'e'
         ) as "ofAnExtension"
    from pg_constraint con
    join pg_class f on f.oid = con.conrelid
    join pg_namespace fn on fn.oid = f.relnamespace
    join pg_class t on t.oid = con.confrelid
    join pg_namespace tn on tn.oid = t.relnamespace
   where con.contype = 'f'
     and fn.nspname not in ('pg_catalog', 'information_schema')
   order by 1
`;

export const THE_DEFINER_FUNCTIONS = `
  select n.nspname || '.' || p.proname as name,
         exists (
           select 1 from pg_depend d
           where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
         ) as "ofAnExtension"
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where p.prosecdef
     and n.nspname not in ('pg_catalog', 'information_schema')
     and has_function_privilege(p.oid, 'execute')
   order by 1
`;

/**
 * What the database said, as a text or nothing at all.
 *
 * The driver answers `null` for a policy with no `with check`, and `null` is not
 * `undefined`: comparing against the wrong one of the two made every correctly written
 * policy look like one whose expression had drifted.
 */
function expressionOf(said: string | undefined | null): string | undefined {
  return said ?? undefined;
}

/**
 * One finding, or none when there is nothing to name.
 *
 * The code is the **first parameter and is called `code`**, which is how
 * `scripts/contract-values.mjs` knows that the text at each call is a code of the public
 * contract. Written any other way, every code in this file would be one the contract
 * passed over, and a value passed over is a contract with no guard.
 */
function named(code: Finding["code"], says: string, names: readonly string[]): Finding[] {
  return names.length === 0 ? [] : [{ code, says, names: [...names] }];
}

/**
 * Everything that belongs to an extension, by name. It is **not** checked: the views of
 * `pg_stat_statements`, which a managed database brings without being asked, read as
 * whoever created them and would otherwise stop every such database from starting. The
 * names go to the log, so that what was passed over is read and not assumed.
 */
export function ofExtensions(
  ...groups: readonly (readonly { readonly name: string; readonly ofAnExtension: boolean }[])[]
): readonly string[] {
  return groups
    .flat()
    .filter((one) => one.ofAnExtension)
    .map((one) => one.name)
    .sort();
}

/** What is wrong with the tables and the views the user can reach. */
export function whatIsUnprotected(
  relations: readonly Relation[],
  accepted: Accepted,
): readonly Finding[] {
  const mine = relations.filter(
    (one) =>
      !one.ofAnExtension && one.readable && !OURS_WITHOUT_CUSTOMER.includes(bareName(one.name)),
  );
  // A name with no schema is read as `public`, which is what the same list means where
  // the filter reads it: `customers.for()` is given Kysely's names, and Kysely says
  // `note`. Compared as it was written, a project that named `note` in both places was
  // exempted by the filter and refused by the start, for a table it had already said it
  // knew about.
  const without = new Set(
    accepted.withoutCustomer.map((said) => (said.includes(".") ? said : `public.${said}`)),
  );
  const tables = mine.filter((one) => one.kind === "table" || one.kind === "partitioned");

  const open = tables
    .filter((one) => !without.has(one.name) && !one.rowSecurity)
    .map((one) => one.name);

  // A table the user owns is read past its own policies unless the table forces them, and
  // a store that owns its tables is the ordinary case in a small service.
  const unforced = tables
    .filter((one) => !without.has(one.name) && one.rowSecurity && one.ownedByTheUser && !one.forced)
    .map((one) => one.name);

  // A table said to have no customer, that has the column, is one of the two the other
  // way round: either the list is wrong or the table is, and both are worth stopping for.
  const saidWithout = tables
    .filter((one) => without.has(one.name) && one.hasCustomerRef)
    .map((one) => one.name);

  const views = mine
    .filter((one) => one.kind === "view" && !one.securityInvoker)
    .map((one) => one.name);

  const copies = mine
    .filter((one) => one.kind === "materialized" && !without.has(one.name))
    .map((one) => one.name);

  return [
    ...named(
      "table_unprotected",
      "row-level security is off, and the filter is the only barrier",
      open,
    ),
    ...named(
      "database_user_unsafe",
      "the user owns it and it does not force row-level security, so its own policies do not apply to it",
      unforced,
    ),
    ...named(
      "table_unprotected",
      "it is named as having no customer and it has a customer_ref column",
      saidWithout,
    ),
    ...named(
      "table_unprotected",
      "it is a view that reads as whoever wrote it, past the policies: it needs security_invoker",
      views,
    ),
    ...named(
      "table_unprotected",
      "it is a materialized view, which is a copy and has no policies",
      copies,
    ),
  ];
}

/**
 * Policies that are not the one this framework writes.
 *
 * Permissive policies **add up**: one more opens the table, whatever the first one says.
 * So a policy of another name, or one of ours whose expression is not ours any more, is
 * the end of the barrier for that table and not a detail.
 */
export function whatPolicyIsUnknown(policies: readonly Policy[]): readonly Finding[] {
  const mine = policies.filter((one) => !one.ofAnExtension && one.forTheUser && one.permissive);
  const ofTheFramework = [
    ...THE_CUSTOMER_POLICIES,
    THE_MIGRATION_POLICY_NAME,
    ...THE_OPEN_POLICIES,
  ];
  const strangers = mine
    .filter((one) => !ofTheFramework.includes(one.policyName))
    .map((one) => one.name);

  // The two that say `true`, read the way they are meant and not by their names.
  //
  // `framework_all` and `framework_across` open a table whole, for the one user that is
  // supposed to read it whole. Made for **this** user they are the barrier gone, and the
  // start reads the catalogue as the user of the routes: so a policy of either name that
  // reaches this user by its own name is a stranger, and so is one of those names whose
  // expression is not `true` at all — a name of ours over somebody else's rule.
  const open = mine.filter((one) => THE_OPEN_POLICIES.includes(one.policyName));
  strangers.push(
    ...open
      .filter(
        (one) =>
          one.forThisUserByName ||
          expressionOf(one.using) !== "true" ||
          expressionOf(one.check) !== "true",
      )
      .map((one) => one.name),
  );
  // The one that lets a migration through is read like the other: by what it says, and
  // never by its name alone. A policy of ours whose expression somebody changed is a
  // stranger wearing our name, which is worse than a stranger.
  const migrationChanged = mine
    .filter(
      (one) =>
        one.policyName === THE_MIGRATION_POLICY_NAME &&
        !(expressionOf(one.using) ?? "").includes(THE_MIGRATION_POLICY),
    )
    .map((one) => one.name);
  const ours = mine.filter((one) => THE_CUSTOMER_POLICIES.includes(one.policyName));
  strangers.push(...migrationChanged);

  const changed = ours
    .filter((one) => expressionOf(one.using) !== THE_POLICY)
    .map((one) => one.name);

  // A policy with no `with check` reads with the rule and **writes without it**: the rows
  // it shows are of this customer, and an insert may still write a row of another. It is
  // not a policy of this framework, and the message says which half is missing rather
  // than saying the expression is wrong, because the expression is not what is wrong.
  const readsOnly = ours
    .filter(
      (one) => expressionOf(one.using) === THE_POLICY && expressionOf(one.check) === undefined,
    )
    .map((one) => one.name);

  const checkChanged = ours
    .filter(
      (one) => expressionOf(one.check) !== undefined && expressionOf(one.check) !== THE_POLICY,
    )
    .map((one) => one.name);

  return [
    ...named(
      "policy_unknown",
      "a permissive policy this framework did not write, and permissive policies add up",
      strangers,
    ),
    ...named(
      "policy_unknown",
      "a policy of this framework whose expression is not the one this framework writes",
      [...new Set([...changed, ...checkChanged])].sort(),
    ),
    ...named(
      "policy_unknown",
      "a policy of this framework with no `with check`: it reads with the rule and writes without it",
      readsOnly,
    ),
  ];
}

/**
 * Foreign keys between two tables of customers that do not carry the customer.
 *
 * Postgres does not apply the policy when it checks a foreign key. Measured on Postgres
 * 17: a user bound to A, which reads no row of B at all, inserts a row pointing at a row
 * of B and the insert is accepted; and when B then deletes its own row, `on delete
 * cascade` reaches across and **the row of A is gone**. One customer deletes another's
 * data, and nothing anywhere records that it happened.
 */
export function whatReferenceMissesTheCustomer(
  references: readonly Reference[],
): readonly Finding[] {
  const open = references
    .filter(
      (one) =>
        !one.ofAnExtension &&
        one.bothHaveCustomer &&
        !(one.carriesOnThisSide && one.carriesOnTheOther),
    )
    .map((one) => `${one.name} (${one.from} -> ${one.to})`);

  return named(
    "reference_without_customer",
    "a key between two tables of customers that does not compare customer_ref on both sides",
    open,
  );
}

/**
 * Functions that run as their owner and that the project has not read.
 *
 * One of these reads past every policy. The case worth the check is not the function
 * written today, which somebody is looking at: it is the one added to a database that
 * already started cleanly a hundred times.
 */
export function whatFunctionIsUnprotected(
  functions: readonly DefinerFunction[],
  accepted: Accepted,
): readonly Finding[] {
  const read = new Set(accepted.definerFunctions);
  const open = functions
    .filter((one) => !one.ofAnExtension && !read.has(one.name))
    .map((one) => one.name);

  return named(
    "function_unprotected",
    "it runs as its owner and reads past the policies, and it is not in definerFunctions",
    open,
  );
}

/** Everything, in the order it is worth reading. */
export function whatIsWrongWithTheDatabase(
  found: {
    readonly relations: readonly Relation[];
    readonly policies: readonly Policy[];
    readonly references: readonly Reference[];
    readonly functions: readonly DefinerFunction[];
  },
  accepted: Accepted,
): readonly Finding[] {
  return [
    ...whatIsUnprotected(found.relations, accepted),
    ...whatPolicyIsUnknown(found.policies),
    ...whatReferenceMissesTheCustomer(found.references),
    ...whatFunctionIsUnprotected(found.functions, accepted),
  ];
}

/**
 * The one error the start answers. It carries every finding, because a deploy that has
 * three of these wants to see three and not to fix one and meet the next.
 */
export function refuseTheDatabase(found: readonly [Finding, ...Finding[]]): AppError {
  const lines = found.map((one) => `  ${one.code}: ${one.names.join(", ")} — ${one.says}`);
  return new AppError({
    kind: "not_configured",
    // The first of them, and never a word chosen here: a refusal with nothing to refuse
    // is not something this answers, and the type says so.
    code: found[0].code,
    message: `The database does not hold the second barrier:\n${lines.join("\n")}`,
  });
}
