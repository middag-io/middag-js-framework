# @middag-io/framework-sql

Database access of the MIDDAG Framework for TypeScript: one client over Postgres and over
D1, where the filter by customer enters every query by itself and, on Postgres, the database
refuses what the filter misses.

> **This package is being built.** `0.2.0` is its first version, issue by issue under
> [middag-io/middag-js-framework#12](https://github.com/middag-io/middag-js-framework/issues/12).
> What is here today is the shape of the client and nothing that runs.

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

## Licence

Apache-2.0.
