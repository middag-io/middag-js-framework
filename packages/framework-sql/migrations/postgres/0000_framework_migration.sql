-- The ledger of the runner, and the one file that cannot be recorded the way the others
-- are. Every other file has its row written before it runs, so that a second runner that
-- reached the same file waits on that row and then fails on its key, with nothing applied
-- twice. This one has no table to write the row in until it has run, so its row is written
-- after. The runner applies it only when `to_regclass` says the table is absent, and it
-- holds the advisory lock while it does, so two runners cannot both create it.
create table framework_migration (
    source text not null,
    number integer not null,
    name text not null,
    sha256 text not null,
    state text not null,
    started_at timestamptz not null default now(),
    finished_at timestamptz,
    constraint framework_migration_key primary key (source, number),
    constraint framework_migration_source check (source in ('framework', 'project')),
    constraint framework_migration_number check (number between 0 and 9999),
    constraint framework_migration_name check (name <> '' and length(name) <= 100),
    -- Lower case hexadecimal, 64 characters: what sha256 writes and nothing else.
    constraint framework_migration_sha256 check (sha256 ~ '^[0-9a-f]{64}$'),
    -- `started` is a file that began and did not end. A file inside a transaction never
    -- leaves one behind, because its row is undone with it; a file marked
    -- `-- no-transaction` does, and that is what stops the next run.
    constraint framework_migration_state check (state in ('started', 'done')),
    constraint framework_migration_finished check ((state = 'done') = (finished_at is not null))
);
