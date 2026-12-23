-- What this database was set up as, written once by the first `migrate` and read by the
-- migrations of the project from then on.
--
-- The names of the users live here and not in the text of a function, because a project
-- chooses them: `users.sql` takes them as arguments, so `app` is a role whose name this
-- framework does not know. One place holds them, and `framework_user()` is how anything
-- else asks.
create table framework_setting (
    key text not null,
    value text not null,
    written_at timestamptz not null default now(),
    constraint framework_setting_key primary key (key),
    constraint framework_setting_key_shape check (key ~ '^[a-z][a-z0-9_]*$'),
    constraint framework_setting_value_shape check (value <> '' and length(value) <= 64)
);

-- The name of one of the users, or a failure.
--
-- There is no name by default on purpose. A permission given to the wrong user is worse
-- than a migration that stops: the first is a door nobody sees, and the second is a
-- message somebody reads.
create function framework_user(which text) returns text
language plpgsql
stable
as $$
declare
    found text;
begin
    select value into found from framework_setting where key = 'user_' || which;
    if found is null then
        raise exception
            'framework_setting holds no user called %. The first `framework-sql migrate` '
            'writes the users, and nothing that grants a permission runs before it.', which;
    end if;
    return found;
end
$$;

-- Nobody runs this but whoever owns the database, which is who runs the migrations.
revoke execute on function framework_user(text) from public;
