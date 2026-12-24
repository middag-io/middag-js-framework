/**
 * The second barrier, read from the catalogue of a real Postgres.
 *
 * Every test here builds a database, breaks one thing in it, and asks what the start would
 * say. The one that carries as much weight as the seven refusals is the first: a database
 * that is right, **with `pg_stat_statements` in `public`**, has to answer nothing at all.
 * Without it, a reader that refused every database would pass the other seven.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import pg from "pg";
import {
  ofExtensions,
  refuseTheDatabase,
  THE_DEFINER_FUNCTIONS,
  THE_POLICIES,
  THE_POLICY,
  THE_REFERENCES,
  THE_RELATIONS,
  whatIsWrongWithTheDatabase,
} from "../src/protection.js";
import type { Accepted, DefinerFunction, Policy, Reference, Relation } from "../src/protection.js";
import { freshDatabase } from "./support/postgres.js";
import { addressOf, verdictOn, whyItFailed } from "./support/needs.js";

const SLOW = 60_000;

// Each test makes a database of its own and reads a real catalogue.
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });

const address = addressOf("TEST_POSTGRES_URL");
const verdict = verdictOn(address !== undefined, process.env["CI"] === "true");

test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

const dropped: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(dropped.splice(0).map((drop) => drop()));
});

/** The table the framework protects, written the way `framework_protect` writes it. */
const PROTECTED = (name: string): string => `
  create table ${name} (customer_ref text not null, id text not null,
    primary key (customer_ref, id));
  alter table ${name} enable row level security;
  alter table ${name} force row level security;
  create policy framework_customer on ${name}
    using (customer_ref = nullif(current_setting('framework.customer_ref', true), ''))
    with check (customer_ref = nullif(current_setting('framework.customer_ref', true), ''));
`;

/** A database with `pg_stat_statements`, one protected table, and whatever else is asked. */
async function given(sql: string): Promise<{
  found: {
    relations: readonly Relation[];
    policies: readonly Policy[];
    references: readonly Reference[];
    functions: readonly DefinerFunction[];
  };
  passedOver: readonly string[];
}> {
  const made = await freshDatabase();
  dropped.push(made.drop);
  const client = new pg.Client({ connectionString: made.url });
  await client.connect();
  try {
    // What a managed database brings without being asked.
    await client.query("create extension pg_stat_statements schema public");
    await client.query(PROTECTED("invoice"));
    if (sql !== "") await client.query(sql);

    const rows = async <Row extends pg.QueryResultRow>(text: string): Promise<readonly Row[]> =>
      (await client.query<Row>(text)).rows;
    const found = {
      relations: await rows<Relation>(THE_RELATIONS),
      policies: await rows<Policy>(THE_POLICIES),
      references: await rows<Reference>(THE_REFERENCES),
      functions: await rows<DefinerFunction>(THE_DEFINER_FUNCTIONS),
    };
    return {
      found,
      passedOver: ofExtensions(found.relations, found.policies, found.references, found.functions),
    };
  } finally {
    await client.end();
  }
}

const NOTHING: Accepted = { withoutCustomer: [], definerFunctions: [] };

/**
 * The same four questions, asked **as somebody else**. The checks are about what this user
 * can reach, and a reader connected as the owner of everything cannot tell that apart from
 * a reader that ignores the question.
 */
async function asAStranger(sql: string, accepted: Accepted = NOTHING): Promise<readonly string[]> {
  const made = await freshDatabase();
  dropped.push(made.drop);
  const owner = new pg.Client({ connectionString: made.url });
  await owner.connect();
  const who = `stranger_${process.pid}_${Math.floor(Math.random() * 100000)}`;
  try {
    await owner.query("create extension pg_stat_statements schema public");
    await owner.query(PROTECTED("invoice"));
    await owner.query(`create role ${who} login password 'x' nobypassrls`);
    await owner.query(`grant usage on schema public to ${who}`);
    await owner.query(`grant select on invoice to ${who}`);
    if (sql !== "") await owner.query(sql.replaceAll("$WHO", who));
  } finally {
    await owner.end();
  }

  const url = new URL(made.url);
  url.username = who;
  url.password = "x";
  const stranger = new pg.Client({ connectionString: url.toString() });
  await stranger.connect();
  let found;
  try {
    const rows = async <Row extends pg.QueryResultRow>(text: string): Promise<readonly Row[]> =>
      (await stranger.query<Row>(text)).rows;
    found = {
      relations: await rows<Relation>(THE_RELATIONS),
      policies: await rows<Policy>(THE_POLICIES),
      references: await rows<Reference>(THE_REFERENCES),
      functions: await rows<DefinerFunction>(THE_DEFINER_FUNCTIONS),
    };
  } finally {
    await stranger.end();
  }

  const back = new pg.Client({ connectionString: made.url });
  await back.connect();
  await back.query(`reassign owned by ${who} to current_user`);
  await back.query(`drop owned by ${who}`);
  await back.query(`drop role ${who}`);
  await back.end();

  return whatIsWrongWithTheDatabase(found, accepted).flatMap((one) =>
    one.names.map((name) => `${one.code} ${name}`),
  );
}

async function findingsOf(sql: string, accepted: Accepted = NOTHING): Promise<readonly string[]> {
  const { found } = await given(sql);
  return whatIsWrongWithTheDatabase(found, accepted).flatMap((one) =>
    one.names.map((name) => `${one.code} ${name}`),
  );
}

describe.skipIf(verdict !== "run")("the second barrier, as the catalogue has it", () => {
  test("a database that is right answers nothing, with the extension in public", async () => {
    // The calibration. A reader that refused everything would pass every test below this
    // one, and this is the only test that would catch it.
    const { found, passedOver } = await given(`
      ${PROTECTED("receipt")}
      alter table receipt add column invoice_id text;
      alter table receipt add foreign key (customer_ref, invoice_id)
        references invoice (customer_ref, id) on delete set null (invoice_id);
      create table currency (code text primary key, name text not null);
      create view invoices_of_mine with (security_invoker = true) as select * from invoice;
    `);

    expect(
      whatIsWrongWithTheDatabase(found, {
        withoutCustomer: ["public.currency"],
        definerFunctions: [],
      }),
    ).toEqual([]);

    // And what it passed over, it says: the views of the extension, which read as whoever
    // created them and would otherwise stop every managed database from starting.
    expect(passedOver).toEqual(["public.pg_stat_statements", "public.pg_stat_statements_info"]);
  });

  test("the expression held here is the one Postgres gives back", async () => {
    // Not the one a migration writes: `pg_get_expr` prints the parsed tree, with the casts
    // it added. A Postgres that prints it differently has to be seen, and this is what
    // sees it — otherwise every policy of this framework would read as one that drifted.
    const { found } = await given("");
    const ours = found.policies.find((one) => one.table === "public.invoice");
    expect(ours?.using).toBe(THE_POLICY);
    expect(ours?.check).toBe(THE_POLICY);
  });

  test("a table with row-level security off is said by name", async () => {
    expect(
      await findingsOf("create table forgotten (customer_ref text not null, id text not null)"),
    ).toEqual(["table_unprotected public.forgotten"]);
  });

  test("a second permissive policy is said, because permissive policies add up", async () => {
    // One more opens the table whatever the first one says, so a reader that only checked
    // that ours is there would see nothing wrong here.
    expect(await findingsOf("create policy also_everyone on invoice using (true)")).toEqual([
      "policy_unknown public.invoice.also_everyone",
    ]);
  });

  test("the policy that lets a migration through is read by what it says, not by its name", async () => {
    // It is the other policy of this framework, and it is checked like the first one: a
    // policy of ours whose expression somebody changed is a stranger wearing our name,
    // which is worse than a stranger, because the name is what a reader trusts.
    expect(
      await findingsOf(`
        drop policy if exists framework_one_user on invoice;
        create policy framework_one_user on invoice using (true) with check (true);
      `),
    ).toEqual(["policy_unknown public.invoice.framework_one_user"]);
  });

  test("and the one the framework itself makes is not said", async () => {
    // The other half of the pair. Without it, a check that refused every
    // `framework_one_user` would pass the test above and refuse every database this
    // framework ever made.
    expect(
      await findingsOf(`
        -- This fixture is a bare database and not one the migrations ran on, so the
        -- function the policy names has to exist here for the policy to be made at all.
        create function framework_is_migration() returns boolean language sql stable
          as $$ select false $$;
        drop policy if exists framework_one_user on invoice;
        create policy framework_one_user on invoice
          using (framework_is_migration()) with check (framework_is_migration());
      `),
    ).toEqual([]);
  });

  test("one of ours with no reading half at all is said too", async () => {
    // A policy made `for insert` has no `using` — it decides writes and leaves reads to
    // whatever else is there. Wearing the name of the one that lets a migration through,
    // it would be read as that one by anything that only compared what it does say.
    expect(
      await findingsOf(`
        create function framework_is_migration() returns boolean language sql stable
          as $$ select false $$;
        drop policy if exists framework_one_user on invoice;
        create policy framework_one_user on invoice for insert with check (true);
      `),
    ).toEqual(["policy_unknown public.invoice.framework_one_user"]);
  });

  test("a policy of ours whose reading half drifted is said, with its writing half ours", async () => {
    // Only `using` is wrong here. A fixture with both halves wrong would pass even if the
    // reading half were never compared, and the reading half is the one that decides what
    // a customer sees.
    expect(
      await findingsOf(`
        drop policy framework_customer on invoice;
        create policy framework_customer on invoice using (true)
          with check (customer_ref = nullif(current_setting('framework.customer_ref', true), ''));
      `),
    ).toEqual(["policy_unknown public.invoice.framework_customer"]);
  });

  test("a policy of ours whose writing half drifted is said, with its reading half ours", async () => {
    expect(
      await findingsOf(`
        drop policy framework_customer on invoice;
        create policy framework_customer on invoice
          using (customer_ref = nullif(current_setting('framework.customer_ref', true), ''))
          with check (true);
      `),
    ).toEqual(["policy_unknown public.invoice.framework_customer"]);
  });

  test("a table the user owns that does not force the policies is said", async () => {
    // Row-level security is on, and the owner of a table is read past it unless the table
    // forces it. A store that owns its own tables is the ordinary case in a small service,
    // and there `enable` without `force` is a barrier that is there and does nothing.
    expect(
      await findingsOf(`
        create table unforced (customer_ref text not null, id text not null);
        alter table unforced enable row level security;
        create policy framework_customer on unforced
          using (customer_ref = nullif(current_setting('framework.customer_ref', true), ''))
          with check (customer_ref = nullif(current_setting('framework.customer_ref', true), ''));
      `),
    ).toEqual(["database_user_unsafe public.unforced"]);
  });

  test("a policy of ours with no `with check` reads with the rule and writes without it", async () => {
    // Written exactly as ours on the reading side, and silent on the writing one: the rows
    // it shows belong to this customer and an insert may still write a row of another.
    expect(
      await findingsOf(`
        drop policy framework_customer on invoice;
        create policy framework_customer on invoice
          using (customer_ref = nullif(current_setting('framework.customer_ref', true), ''));
      `),
    ).toEqual(["policy_unknown public.invoice.framework_customer"]);
  });

  test("a key between two customers' tables that does not carry the customer is said", async () => {
    // Measured on Postgres 17: the check of a foreign key does not apply the policy, so a
    // row of A may point at a row of B — and when B deletes its row, `on delete cascade`
    // reaches across and the row of A is gone.
    expect(
      await findingsOf(`
        create table head (customer_ref text not null, id text primary key);
        alter table head enable row level security; alter table head force row level security;
        create policy framework_customer on head
          using (customer_ref = nullif(current_setting('framework.customer_ref', true), ''))
          with check (customer_ref = nullif(current_setting('framework.customer_ref', true), ''));
        create table line (customer_ref text not null, id text primary key,
          head_id text references head (id));
        alter table line enable row level security; alter table line force row level security;
        create policy framework_customer on line
          using (customer_ref = nullif(current_setting('framework.customer_ref', true), ''))
          with check (customer_ref = nullif(current_setting('framework.customer_ref', true), ''));
      `),
    ).toEqual(["reference_without_customer line_head_id_fkey (public.line -> public.head)"]);

    // The same two tables, with the customer in the key on both sides: nothing to say.
    expect(
      await findingsOf(`
        ${PROTECTED("head")}
        ${PROTECTED("line")}
        alter table line add column head_id text;
        alter table line add foreign key (customer_ref, head_id)
          references head (customer_ref, id) on delete set null (head_id);
      `),
    ).toEqual([]);
  });

  test("a function that runs as its owner is said unless the project read it", async () => {
    const sql =
      "create function peek() returns setof invoice language sql security definer as $$ select * from invoice $$";

    expect(await findingsOf(sql)).toEqual(["function_unprotected public.peek"]);
    // And one the project has read and accepted is not a finding, which is what makes the
    // list of accepted functions worth having.
    expect(
      await findingsOf(sql, { withoutCustomer: [], definerFunctions: ["public.peek"] }),
    ).toEqual([]);
  });

  test("a view that reads as whoever wrote it is said, and one that does not is not", async () => {
    expect(await findingsOf("create view everything as select * from invoice")).toEqual([
      "table_unprotected public.everything",
    ]);
    expect(
      await findingsOf("create view mine with (security_invoker = true) as select * from invoice"),
    ).toEqual([]);
  });

  test("a materialized view is a copy, and is said unless it has no customer", async () => {
    const sql = "create materialized view a_copy as select * from invoice";
    expect(await findingsOf(sql)).toEqual(["table_unprotected public.a_copy"]);
    expect(
      await findingsOf(sql, { withoutCustomer: ["public.a_copy"], definerFunctions: [] }),
    ).toEqual([]);
  });

  test("a table said to have no customer that has the column is said", async () => {
    // Either the list is wrong or the table is, and both are worth stopping for.
    expect(
      await findingsOf(
        "create table currency (customer_ref text not null, code text primary key)",
        {
          withoutCustomer: ["public.currency"],
          definerFunctions: [],
        },
      ),
    ).toEqual(["table_unprotected public.currency"]);
  });

  test("a table this user cannot read is not this user's hole", async () => {
    // The question is what **this** user can reach. A table it cannot read is a table no
    // query of this service can leak through, and refusing to start over it would make a
    // service answer for a neighbour's tables in the same database.
    expect(
      await asAStranger("create table not_for_them (customer_ref text not null, id text not null)"),
    ).toEqual([]);

    // And the same table, once it can read it, is a finding.
    expect(
      await asAStranger(`
        create table now_for_them (customer_ref text not null, id text not null);
        grant select on now_for_them to $WHO;
      `),
    ).toEqual(["table_unprotected public.now_for_them"]);
  });

  test("the error carries every finding, so a deploy sees them all at once", async () => {
    const findings = whatIsWrongWithTheDatabase(
      (
        await given(`
          create table forgotten (customer_ref text not null, id text not null);
          create view everything as select * from invoice;
        `)
      ).found,
      NOTHING,
    );
    expect(findings.length).toBeGreaterThan(0);
    const error = refuseTheDatabase(findings as [(typeof findings)[0], ...typeof findings]);
    expect(error.kind).toBe("not_configured");
    expect(error.message).toContain("public.forgotten");
    expect(error.message).toContain("public.everything");
  });
});
