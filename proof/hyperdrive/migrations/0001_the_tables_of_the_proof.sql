-- The tables of the proof, as a project of the framework would write them.
--
-- `framework_protect` is for a table of a customer: it turns row-level security on, forces
-- it, grants the user of the service what it needs, and writes the one policy of the
-- framework. `framework_share` is for a table that belongs to nobody, and gives reading
-- and nothing else. Both come from the migrations of `@middag-io/framework-sql`, which the
-- proof runs out of the packed file like any other project.
--
-- The names are the ones the suites the package publishes work on, so that the Worker can
-- run them here when `customers.across()` has a user with rights on a protected table.
-- See `proof/hyperdrive/README.md`.
create table memo (
    id text primary key,
    customer_ref text not null,
    text text not null
);
select framework_protect('memo');

create table memo_tag (
    id text primary key,
    customer_ref text not null,
    memo_id text not null
);
select framework_protect('memo_tag');

create table catalogue (
    id text primary key,
    name text not null
);
select framework_share('catalogue');
