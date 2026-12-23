# @middag-io/framework-sql

Database access of the MIDDAG Framework for TypeScript: one client over Postgres and over
D1, where the filter by customer enters every query by itself and, on Postgres, the database
refuses what the filter misses.

> **This package is being built.** `0.2.0` is its first version, issue by issue under
> [middag-io/middag-js-framework#12](https://github.com/middag-io/middag-js-framework/issues/12).
> What is here today is the shape of the client, and the program that runs the
> migrations.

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

## The difference between the two, in the type

D1 has no open transaction: what is all or nothing goes in one `batch()`. So `transaction()`
is in `PostgresDatabase` and not in `Database`, and a project that calls it on D1 does not
compile. The differences that a type cannot carry — time, the second barrier, the users and
the migrations — are the table of this file, when each one lands.

## Of Kysely, only what a project writes

The query is Kysely's and its types stay in sight, so that a project reads the same
documentation everybody else reads. What runs a query is ours: `run`, `atomic` and, on
Postgres, `transaction`. This package re-exports from Kysely only what a project writes by
hand — `Generated`, `ColumnType`, `Selectable`, `Insertable`, `Updateable` and the tag `sql`
— and the builder itself is reached by `database.query`.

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

## Licence

Apache-2.0.
