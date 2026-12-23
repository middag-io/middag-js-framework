-- The name of the environment this database is, written once by the first `migrate` and
-- read by every `openPostgres` that was given one. One row, and the check on `one_row` is
-- what keeps it one: a second insert collides on the key instead of adding a second name.
create table framework_environment (
    one_row boolean not null default true,
    name text not null,
    written_at timestamptz not null default now(),
    constraint framework_environment_key primary key (one_row),
    constraint framework_environment_one_row check (one_row),
    constraint framework_environment_name check (name <> '' and length(name) <= 64)
);
