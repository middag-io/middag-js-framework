-- The same table as on Postgres, in the dialect of SQLite, for a D1 database.
--
-- The ledger has no file here: on D1 the runner is Wrangler's, and what it applied is in
-- its own `d1_migrations`. The name of the environment is not written by this file either.
-- Wrangler applies the same folder to the test database and to production, so a migration
-- that wrote the name would give both the same one; `framework-sql environment-d1` writes
-- it, once in each database.
create table framework_environment (
    one_row integer not null primary key default 1 check (one_row = 1),
    name text not null check (name <> '' and length(name) <= 64),
    written_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
