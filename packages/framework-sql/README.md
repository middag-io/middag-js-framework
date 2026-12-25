# @middag-io/framework-sql

Database access of the MIDDAG Framework for TypeScript: one client over Postgres and over
D1, where the filter by customer enters every query by itself and, on Postgres, the database
refuses what the filter misses.

> **This package is being built.** `0.2.0` is its first version, issue by issue under
> [middag-io/middag-js-framework#12](https://github.com/middag-io/middag-js-framework/issues/12).
> What is here today is the client of both databases, the filter by customer, and the
> program that runs the migrations.

## It does not

- Make the database, or keep its passwords.
- Choose the provider: any Postgres from version 17 serves, reached directly from Node.js or
  through Hyperdrive from a Worker.
- Hold a rule of an application: those live in the modules.

## The two barriers

| Where    | What stops a query that forgot the customer                           |
| -------- | --------------------------------------------------------------------- |
| Postgres | The filter, **and** the policy of the database, which refuses the row |
| D1       | The filter alone: D1 has no row-level security                        |

For a new service with several customers, Postgres.

## The second barrier, on Postgres

The filter protects the queries that go through it. A mistake in the filter, or a query
written around it, would still read everybody. On Postgres the database refuses as well:
each table of a customer has a policy that compares the customer of the row with the one
set for the transaction.

Every transaction sets it, in the same trip that carries the limits of time, and it ends
with the transaction. A connection handed back to the pool carries no customer to whoever
has it next.

```sql
create table invoice (customer_ref text not null, id text not null,
  primary key (customer_ref, id), total int not null);
select framework_protect('invoice');
```

`framework_protect` turns row-level security on and **forces** it, gives the user of the
service what it needs on the table and on the sequences that belong to it, and writes the
policy. Forcing it is not a detail: without `force`, the owner of a table reads past its own
policies, and in a small service the owner is often who connects.

`framework_share('currency')` is the other one, for a table that belongs to no customer. It
gives **reading** to `app` and to `across`, and nothing else: a service that writes a table
of no customer says so itself, with a grant of its own that a reader of the migration sees.

A table shared before `0007` has no grant to `across` and carries no policy of ours, so
nothing can find it to put one on: run `framework_share` on it again.

### A key between two customers' tables carries the customer

This is the one that looks like zeal and is not.

**Postgres does not apply the policy when it checks a foreign key.** Measured on Postgres 17,
with a user bound to customer A, row-level security on and forced, and a key that names only
the id:

```
invoices_a_can_see | 0          -- A sees no invoice of B
INSERT 0 1                      -- and still points a receipt at one
```

A reads nothing of B and still writes a row that refers to a row of B. Then B deletes its own
invoice, which is an ordinary thing for B to do:

```
r-of-a|A|i-of-b        -- the receipt of A
DELETE 1               -- B deletes its invoice
A's receipts now: 0    -- the receipt of A is gone
```

**That is not a leak, it is one customer deleting another's rows.** A never saw anything,
never did anything, and lost the row, and nothing anywhere records that it happened.

So the key carries `customer_ref` on both sides, and then the database refuses what is wrong:

```sql
create table invoice (customer_ref text not null, id text not null,
  primary key (customer_ref, id));

create table receipt (customer_ref text not null, id text not null, invoice_id text,
  primary key (customer_ref, id),
  foreign key (customer_ref, invoice_id)
    references invoice (customer_ref, id) on delete set null (invoice_id));
```

`on delete set null (invoice_id)` **names the column, and only that one.** Measured on
Postgres 17, with the invoice deleted:

```
A|r-1|(null)          -- with the name:    the customer stays, the key is emptied
(null)|r-1|(null)     -- without the name: the customer goes too
```

Written without the names, `set null` empties every column of the key, `customer_ref` with
it. The row survives with no customer, and a row with no customer is shown to nobody: the
policy compares it against the customer of the transaction, and a comparison with `null` is
never true. The row is still there, holding whatever it held, and out of everybody's reach.

**A unique key carries `customer_ref` too**, the primary key and every other one. Without it,
a value that one customer already used is refused to the next one, and the refusal says that
somebody has it. So it is `unique (customer_ref, number)`, and never `unique (number)`. The
start does not check this one.

### What stops the start

A store reads the catalogue once when it opens, and refuses to start rather than run over a
database where the barrier is not there. Each of these is born in a migration that looked
harmless, and none of them shows up in a test that reads its own customer's rows.

**It reads before it serves anything, so a database that does not answer is a service that
does not start.** That is the shape this is worth having in: a check that could be skipped
when the database was slow would be a check nothing ever had to pass. A deploy during a
maintenance window of the database does not come up, and says why.

One connection for each user, and one transaction, so a start costs two connections and not
twelve — which matters on a Worker, where Hyperdrive gives one a budget of them.

| Found                                                                                         | Code                         |
| --------------------------------------------------------------------------------------------- | ---------------------------- |
| The user is a superuser, has `BYPASSRLS`, or owns a table that does not force the policies    | `database_user_unsafe`       |
| A table the user can read, outside `withoutCustomer`, with row-level security off             | `table_unprotected`          |
| A permissive policy this framework did not write, or one of ours whose expression is not ours | `policy_unknown`             |
| A key between two tables of customers that does not compare `customer_ref` on both sides      | `reference_without_customer` |
| A `security definer` function the user can run that is not in `definerFunctions`              | `function_unprotected`       |
| A table of `withoutCustomer` that has a `customer_ref` column                                 | `table_unprotected`          |
| A view that is not `security_invoker`, or a materialized view outside `withoutCustomer`       | `table_unprotected`          |
| `app` and `framework` are one credential written twice, with no `same_user`                   | `database_user_unsafe`       |
| `framework` can reach a table of the project, which it is read before the customer is known   | `database_user_unsafe`       |

Permissive policies **add up**, so one more opens the table whatever the first one says: a
policy of another name beside ours is the end of the barrier for that table, and not a detail.

A policy of ours with no `with check` is refused too. It reads with the rule and writes
without it: the rows it shows belong to this customer, and an insert may still write a row of
another.

**What belongs to an extension is not checked**, and its names go to the log.
`pg_stat_statements`, which many managed databases bring without being asked, puts two views
in `public` that read as whoever created them; checked like the rest, they would stop every
such database from starting.

```ts
const store = await openPostgres({
  timeoutMs: 2_000,
  withoutCustomer: ["public.currency"],
  // Functions that run as their owner, which somebody read and accepted.
  definerFunctions: ["public.audit_trail"],
});
```

## The difference between the two, in the type

D1 has no open transaction: what is all or nothing goes in one `batch()`. So `transaction()`
is in `PostgresDatabase` and not in `Database`, and a project that calls it on D1 does not
compile.

**Nothing outside the database is called inside `transaction()`:** no other system, no e-mail,
no file. It is not undone with the rest, and the rows stay locked while it answers. It is
called after the transaction ends.

## And the differences a type cannot carry

|                        | Postgres                                                                                                                                   | D1                                                                                                                                                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Transaction**        | `transaction()`, open, as many statements as the work needs.                                                                               | None. `atomic()` is one `batch()`, and the type has no `transaction()` at all.                                                                                                                                                                                  |
| **Time**               | The limit is of the whole transaction, and the database stops the query.                                                                   | The limit is of the waiting alone: D1 takes none of its own, so **the query goes on**. A read that passes it is `dependency_failed` (`database_timeout`), and a write is `outcome_unknown` (`write_outcome_unknown`), because nobody can say whether it landed. |
| **The second barrier** | The filter, **and** the policy of the database, which refuses the row ([#17](https://github.com/middag-io/middag-js-framework/issues/17)). | The filter alone. D1 has no row-level security, so a query this package did not build is a query with no barrier.                                                                                                                                               |
| **Users**              | A user of the project and another for the tables of the framework ([#18](https://github.com/middag-io/middag-js-framework/issues/18)).     | None. D1 has no users and no grants: whoever holds the binding may do everything the database can do.                                                                                                                                                           |
| **Migrations**         | Numbered, run once, by this package ([#16](https://github.com/middag-io/middag-js-framework/issues/16)).                                   | The same ones. What `wrangler d1 migrations` keeps of its own is outside this package, and mixing the two is a thing to decide once, not twice.                                                                                                                 |

**A remote D1 was never tried.** Everything above was measured in the local D1 of the
Workers runtime, which is where the tests run. This line stays until the proof of
[#12](https://github.com/middag-io/middag-js-framework/issues/12), or a service of ours,
has used a remote one.

## The filter by customer

A store hands out no database of its own. A project asks for the database of the customer
in hand, and every query of it carries `customer_ref` by itself — in the `where`, in the
`on` of a join so that a left join stays one, inside a subquery, a common table expression
and each side of a union, and in an `update` and a `delete`:

```ts
const store = openD1<Tables>({ database: env.DB, timeoutMs: 5_000 });

const database = store.customers.for(context); // customer_required with no customer
const mine = await database.run(database.query.selectFrom("note").selectAll());

// Every customer at once, for a job or a list of the operator. The reason goes to the log
// with the request and the actor, and an empty one is refused.
const all = store.customers.across(context, "the nightly list of unpaid invoices");
```

On Postgres that query goes out as the user `across`, which holds a grant and a policy of
its own on every table `framework_protect`, `framework_share` and `framework_internal`
touch — made by `0007`, and by nothing before it. A store with no credential for `across`
refuses the call with `across_not_available` rather than serving it as the user of the
routes, which would answer the rows of one customer to a question asked about all of them.

Declare the column so that the types say what the filter does:

```ts
import type { ColumnType } from "@middag-io/framework-sql";

type CustomerRef = ColumnType<string, string | undefined, never>;

interface Tables {
  note: { id: string; customer_ref: CustomerRef; text: string };
}
```

Read like any other column; given on an insert or left to the filter to fill in; and
`never` on an update, which is the type saying what the client refuses at run time.

### What a write may say

| What the project writes                                        | What happens                                                                    |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Insert with no customer                                        | The customer is filled in                                                       |
| Insert with its own customer                                   | Taken as it is                                                                  |
| Insert with another customer, alone or among its own           | `customer_mismatch`, before the database                                        |
| Several rows, one of them with no customer                     | The same                                                                        |
| Insert from a query, or `replace into`                         | `insert_source_refused`: the customer of each row cannot be read before it runs |
| Update that changes the customer, in `set` or in `on conflict` | `customer_change_refused`                                                       |
| `on conflict do update` that finds the row of another customer | **Nothing changes and nothing warns.** Guard it with `expectRows`               |
| `on conflict do nothing` that finds that row                   | Nothing changes and nothing warns                                               |

The row to read twice is `on conflict do update`. The filter is in the `where` of the
update, so the row of the other customer is left alone — and an upsert that changed
nothing looks exactly like one whose row was not there. Write it as a step of `atomic()`
with `expectRows(query, 1)` when the difference matters, and the write undoes itself
instead of passing for done. On Postgres, from
[#17](https://github.com/middag-io/middag-js-framework/issues/17), the database refuses
the case outright and the client answers `conflict` (`row_exists`).

### What the filter will not read

Plain SQL — the `sql` tag — is refused in `for()` with `raw_sql_refused`, wherever it is:
as the whole query, as a column, in a `where`, in an `order by`. The filter cannot read it,
and what it cannot read it cannot answer for. `merge` is refused for the same reason, and
the schema is not changed from a database bound to a customer. `across()` takes plain SQL,
because it promises nothing about customers.

A kind of node the filter does not know is refused too (`query_node_unknown`), so a new
version of Kysely stops the query instead of quietly passing one through unfiltered.

### Two locks, and neither one is the other

The filter puts the customer into the tree of the query, so the SQL that leaves is filtered
whoever compiles it. The second lock — the policies of
[#17](https://github.com/middag-io/middag-js-framework/issues/17) on Postgres — refuses the
row underneath, and D1 has nothing of the sort.

They do not replace each other. A query that this package did not build, or one written
around the filter, is stopped only by the policy; and a foreign key between two tables with
no customer on both sides lets **one customer delete another's rows** without ever reading
them, which is the case the filter cannot see at all. The other way round, a perfectly
filtered query still needs the client to run it: the limit of time, the transaction and, on
Postgres, the setting the policy reads, all live in `run()`, `atomic()` and `transaction()`
— which is why `execute()` of a Kysely builder is refused with `query_not_run_here`.

## Of Kysely, only what a project writes

The query is Kysely's and its types stay in sight, so that a project reads the same
documentation everybody else reads. What runs a query is ours: `run`, `atomic` and, on
Postgres, `transaction`. This package re-exports from Kysely only what a project writes by
hand — `Generated`, `ColumnType`, `Selectable`, `Insertable`, `Updateable` and the tag `sql`
— and the builder itself is reached by `database.query`.

## From a Worker, through Hyperdrive

A Worker has no pool of its own: a connection opened by one request cannot be counted on
in the next. Hyperdrive keeps the connections near the database, so a Worker may open one
for each request at a low cost, and the client is given the address of a binding and not
the address of the database.

### One connection for each request, and only one

In a Worker the connection belongs to the `Context` of the request: it is opened at the
first query of that context, used by every query after it, and closed when the context
ends. Two queries of one context therefore **wait for each other**, and the wait counts
against the limit of whichever is waiting. From Node.js nothing of this applies: the pool
answers each query with a connection of its own.

A call that has no context — the check at the start, and whatever runs before a request
exists — opens a connection of its own and closes it before it answers. There is nothing
to hang it on, and a connection nobody closes lives as long as the isolate does.

With three users of the database, one request holds up to three connections, one for each
address. That is the number to put beside the limit of connections of the Worker and of
the database. The check at the start costs one more for each user it asks, once, before
the first request.

### The client of the outside, used inside a transaction

The mistake is easy to make and reads the same in both runtimes:

```ts
await database.transaction(async (tx) => {
  await tx.run(/* … */);
  await database.run(/* … */); // the client of the outside, by mistake
});
```

**It does not end the same way.**

| Runtime  | What happens                                                                                                                                                                                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A Worker | The second query asks for the connection the transaction is holding, so it waits for itself. The transaction began first, so its limit ends first: it is undone with `database_timeout`, and the query that was waiting never runs — it is refused with `transaction_open` (`internal`). Nothing is written. |
| Node.js  | The pool hands out a second connection, so the query does not wait — and it runs **outside** the transaction. When the transaction is undone, that row stays.                                                                                                                                                |

The row that stays in Node.js is the reason this is written down rather than left to be
discovered: the two endings are different, and only one of them is loud.

### The seven things to configure

The commands are of `wrangler` 4.173.1, the version this repository pins. A newer one may
spell a subcommand differently; where this already differs from what the documentation of
Cloudflare shows, both forms are given.

1. **The cache of queries off, in every configuration.** With it on, a read right after a
   write shows the old row: measured, 39 of 40 times. With it off, 40 of 40 showed the new
   one.

   ```bash
   wrangler hyperdrive create notes-app --connection-string="postgres://..." --caching-disabled
   ```

2. **The certificate of the database checked in full.** Upload the authority that signed
   it — the public one of the provider, or your own — and ask for `verify-full`, which
   checks the chain and the name. Write down who changes it when the provider rotates it:
   a certificate nobody owns expires on a Sunday.

   ```bash
   wrangler cert upload certificate-authority --name notes-ca --ca-cert ./ca.pem
   wrangler hyperdrive create notes-app \
     --connection-string="postgres://..." --caching-disabled \
     --sslmode verify-full --ca-certificate-id <uuid of the upload>
   ```

   The pinned `wrangler` names that subcommand `certificate-authority`; the documentation
   of Cloudflare has shown it as `certificate-authority-chain`. The help of the `wrangler`
   you have says which of the two it takes.

3. **One configuration for each user of the database.** The application, the framework and
   what reads across customers are three users with three sets of permissions, so they are
   three Hyperdrive configurations and three bindings. One configuration shared by all
   three gives every request the permissions of the widest of them.

4. **The Worker near the database.** A transaction is several trips, and far from the
   database each of them is paid: 22 and 31 ms at the median near it, 528 and 648 ms far
   from it, for the same read and the same write.

   ```jsonc
   // wrangler.jsonc
   { "placement": { "mode": "smart" } }
   ```

5. **The migrations by a direct path, from the pipeline, and never through Hyperdrive.** A
   migration is long, holds locks, and must run once and in order; a pooled connection that
   is handed back in the middle of that is a half-applied schema.

6. **Who may connect.** A public database accepts only the addresses it needs, and a
   private one is reached through a tunnel. The addresses Hyperdrive comes from are shared
   by every customer of Cloudflare, so a list of addresses is not a password and never
   replaces one. A new rule does not close the connections that are already open: close
   them after making it, or the old ones outlive the rule.

7. **How many connections fit.** Add the limit of every Hyperdrive configuration
   (`--origin-connection-limit`), what the migrations open, and what the provider keeps for
   itself; the sum stays under what the database accepts. A configuration that may open
   more than its share takes the database down for the others, and the request that finds
   no connection is the one that fails.

### A connection that falls

Hyperdrive answers `08006` when the database ends the connection, `transaction_timeout`
among the reasons. A connection that is cut with nothing said — a tunnel that falls, a
process that is killed, a proxy in between — carries no code at all. Measured in both
runtimes, with the same client:

| How the connection ends                                            | What the driver gives                                           |
| ------------------------------------------------------------------ | --------------------------------------------------------------- |
| An `ErrorResponse` of the protocol, which is what Hyperdrive sends | an error with the code `08006`                                  |
| The socket is destroyed, with nothing said                         | an error with **no code**, `Connection terminated unexpectedly` |

What the project sees does not depend on which of the two it was. What decides is the
moment: before `COMMIT` was sent, the transaction was undone, and the answer is
`database_timeout` when our own clock had passed its limit and `database_unavailable`
when it had not; after `COMMIT` was sent and with no answer, it is `write_outcome_unknown`,
because nobody knows whether it was written.

## The migrations, and the program that runs them

`framework-sql` is the program of this package. It applies, on Postgres, the migrations of
the framework and then those of the project, each file once and in order.

```bash
export DATABASE_OWNER_URL='postgres://owner:…@db.example:5432/app'

npx framework-sql migrate --environment production
npx framework-sql migrate --environment production --plan   # says what would run
npx framework-sql status
```

The address is the environment variable `DATABASE_OWNER_URL` and never an argument, so that
it is not in the history of a shell, in the arguments of a process, or in a line of a log.
The user it names creates and changes tables; the service never has it.

A file is `NNNN_name.sql`, with four digits and lower case words. The files of the framework
come first, and the two sets are numbered apart: `framework` and `project` are two sources,
each with its own count.

| Refused                  | What happened                                             |
| ------------------------ | --------------------------------------------------------- |
| `migration_pool_refused` | The address reaches a pool that does not keep the session |
| `migration_running`      | Another runner has the lock, or got to the file first     |
| `migration_changed`      | A file that already ran is not the file that ran          |
| `migration_out_of_order` | A new file is numbered below one already applied          |
| `migration_unfinished`   | A file that runs alone began and did not end              |
| `migration_missing`      | A file that already ran is no longer in the folder        |
| `environment_mismatch`   | This database already says it is another environment      |

### One runner at a time, and why the address is the guard

The runner takes `pg_try_advisory_lock`, a lock of the **session**, and waits up to `--wait`
seconds (60 by default) before it stops with `migration_running`. Before each file it asks
again whether its own connection still holds the lock.

That is why it refuses an address that does not reach Postgres itself. It finds out by
opening two connections: the first reads `pg_backend_pid()`, the second opens a transaction
and reads its own, and then the first reads again with that transaction still open. Straight
to Postgres the two are different and the first does not change. Reading the number twice on
one connection would prove nothing, because a client alone in a pool is handed the same
session every time it asks.

**Behind a pool of transactions this refusal is the only guard there is.** Measured against
PgBouncer 1.26.2 in `transaction` mode: two clients share one connection to the server, so
`pg_try_advisory_lock` answers yes to **both** — the second is the same session asking again,
and the lock is reentrant — and the check that the lock is still ours answers yes to both as
well, because both of them are that one backend. Two runners would each believe they were
alone. A pool in `session` mode keeps the session, passes the probe, and keeps the lock; the
refusal is of a pool of transactions and not of every pool.

### The row is written before the file runs

Each file runs in a transaction, with its row in `framework_migration` written **first**, and
the source and the number are its key. A second runner that reached the same file waits on
that row and then fails on the key, having changed nothing. It is the ledger that makes a file
run once, and not the lock: with the lock off, the two runners still end with the file applied
exactly once.

A file whose first line is exactly `-- no-transaction` runs outside one, which is how
`create index concurrently` is written. Such a file is not undone when it fails: its row stays
`started`, and the next run stops with `migration_unfinished` rather than guessing. To get out
of that, read what the file left, finish it by hand, and then mark the row done:

```sql
update framework_migration set state = 'done', finished_at = now()
 where source = 'project' and number = 7;
```

There is no migration that goes back. What undoes a change is a new migration that says so.

**A migration adds, and what nobody uses any more goes in a later version.** For a while the
previous version runs on the new tables: during the deploy, and again when somebody goes
back to it. So a column leaves in two versions. The first one stops reading and writing it,
and the migration that drops it comes with the next.

### The environment a database says it is

The first `migrate` writes the name of `--environment` into `framework_environment`, which
holds one row. After that, a `migrate` with another name stops with `environment_mismatch`
before anything is changed, which is what stands between a command pointed at the wrong
database and the data in it.

On D1 the name is **never** written by a migration: Wrangler applies one folder to the test
database and to production, so a migration that wrote the name would give both the same one.
It is written by a command of its own, once in each database, and it writes only when the
table is empty:

```bash
npx framework-sql add-d1 --dir migrations          # copies what is missing, renumbered
npx wrangler d1 migrations apply DB
npx framework-sql environment-d1 --environment production \
  | xargs -0 npx wrangler d1 execute DB --remote --command
```

### A released migration never changes

`contracts/migrations.json` of the repository holds the SHA-256 of every migration of the
framework, and the `contracts` job of the CI fails when one changes or disappears. No label
lets that through: a database that already ran a file cannot be asked to run it again, so
there is no upgrade note that would make it safe. `contracts/tables.json` holds the tables and
their columns, read from a database the migrations made.

## A new environment, in order

1. The database exists, and you have the address of somebody who **owns** it. This package
   does not make the server.
2. `psql "$DATABASE_ADMIN_URL" -f node_modules/@middag-io/framework-sql/users.sql`, once.
   It makes `app`, `framework`, `across` and the owner, takes `connect` away from everybody
   else, and stops rather than carry on when something is not as it says. Give other names
   with `-v app=shop_app` and the like: a user in Postgres belongs to the whole server, and
   two services on one server may not share one.
3. A password for each, with `\password <name>` inside `psql`. The file makes none on
   purpose: a password given that way goes into no file, no shell history and no log of the
   server.
4. The migrations, by a direct path to the database and with the credential of the owner,
   which the service never has.
5. The service, with the credentials of `app` and `framework`, and of `across` only when it
   uses `customers.across()`.

**Who runs step 2 has to own the database.** For anybody else, taking `connect` away from
`public` is only a warning of Postgres and everybody goes on connecting — the script would
end green over a database that is still open. It refuses to start in that case, and reads
the catalogue again at the end rather than trust that the command worked.

## Licence

Apache-2.0.
