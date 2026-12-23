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
compile.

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

> The Postgres client that uses this is being built, in
> [middag-io/middag-js-framework#26](https://github.com/middag-io/middag-js-framework/issues/26).
> What is already true is everything below: it is of Hyperdrive and of the database, and
> not of this package.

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
