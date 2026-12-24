-- One user for everything, for a provider that will not let a project make users.
--
-- `middag-io/middag-js-framework#18` asks for this mode and says what it costs. The service,
-- the migrations and the tables of the framework are one user, so the three things that
-- being apart gave for free have to be said instead:
--
--  1. **A migration has to be able to change rows.** `force row level security` holds for
--     the owner too, so a migration with an `update` would change **nothing, with no
--     error**: the policy compares a customer the migration has not set. A migration says
--     it is one by setting `framework.migration`, and the policy accepts that.
--  2. **The tables of the framework have to be read before the customer is known.** With
--     the users apart that is what `framework` is for. Here the client says
--     `framework.internal` in its own transaction, and only where that is what it is
--     doing.
--  3. **Both marks are in the hands of whoever is in the service.** The `README.md` says
--     so: plain SQL of an attacker inside the service can set either of them, or another
--     customer. This mode is weaker than being apart, and it is written down rather than
--     sold as the same thing.
--
-- **The mark of a migration is set in the connection and not with `set local`.** A file
-- whose first line is `-- no-transaction` runs outside one, and a `set local` there is
-- lost before the first statement.
create function framework_same_user() returns boolean
language sql
stable
as $$
    -- Read softly and not through `framework_user()`, which fails when a key is not
    -- there: these functions are asked inside a policy, on every row, and a policy that
    -- raises is a table nobody can read at all.
    select coalesce((select value from framework_setting where key = 'users'), 'apart')
         = 'same_user'
$$;

-- Says whether this transaction is a migration.
--
-- **It does not read the mode, and the first version of it did.** Measured on Postgres 17,
-- with an owner that is not a superuser — which is the case every managed database gives:
--
--     insert into t (customer_ref, id, n) values ('a','x',1);
--     ERROR:  new row violates row-level security policy for table "t"
--
-- `force row level security` holds for the owner, and the owner is who runs the
-- migrations. So **no migration can write to a protected table in either mode**, not only
-- where there is one user — a project cannot seed a table it has just protected, and
-- `middag-io/middag-js-framework#18` asks in writing that a migration with an `update`
-- change every row *in both modes*. The issue scopes this mark to one mode; the database
-- says otherwise, and the database is what runs.
--
-- What keeps it honest is **who** the policy is for, and not which mode it is: it is made
-- for the role that ran `framework_protect`, which is the owner. With the users apart,
-- `app` is another role and setting this mark buys it nothing. With one user for
-- everything they are the same role, and the `README.md` says that is what this mode costs.
create function framework_is_migration() returns boolean
language sql
stable
as $$
    select coalesce(current_setting('framework.migration', true), '') = 'yes'
$$;

create function framework_is_internal() returns boolean
language sql
stable
as $$
    select framework_same_user()
       and coalesce(current_setting('framework.internal', true), '') = 'yes'
$$;

revoke execute on function framework_same_user() from public;
revoke execute on function framework_is_migration() from public;
revoke execute on function framework_is_internal() from public;

-- The two functions of `middag-io/middag-js-framework#17` again, with the policy that
-- listens for those marks. They are replaced and not edited: `0004` is released, its
-- SHA-256 is in `contracts/migrations.json`, and a database that already ran it cannot be
-- asked to run it again. A function is the one thing a later migration can say anew.
create or replace function framework_protect(table_name text) returns void
language plpgsql
as $$
declare
    the_table regclass;
    app_user text;
    owned record;
begin
    the_table := to_regclass(table_name);
    if the_table is null then
        raise exception 'framework_protect: there is no table called %', table_name;
    end if;

    -- A table of a customer says so in a column that refuses null. Without it the policy
    -- below would compare against nothing, and a row with no customer is a row that the
    -- policy never shows to anybody again.
    if not exists (
        select 1 from pg_attribute a
        where a.attrelid = the_table and a.attname = 'customer_ref'
          and a.attnum > 0 and not a.attisdropped and a.attnotnull
    ) then
        raise exception
            'framework_protect: % has no customer_ref that refuses null, so it is not a '
            'table of a customer.', table_name;
    end if;

    app_user := framework_user('app');

    execute format('alter table %s enable row level security', the_table);
    -- And **forced**: without this the owner of the table reads past its own policies,
    -- and in a small service the owner is often who connects.
    execute format('alter table %s force row level security', the_table);
    execute format(
        'grant select, insert, update, delete on %s to %I', the_table, app_user);

    -- The sequences that belong to the table, which is what a `serial` or an identity
    -- column makes. A second run finds one made since the first.
    for owned in
        select s.oid::regclass as name
        from pg_class s
        join pg_depend d on d.objid = s.oid and d.classid = 'pg_class'::regclass
        where s.relkind = 'S' and d.refobjid = the_table and d.deptype = 'a'
    loop
        execute format('grant usage, select on sequence %s to %I', owned.name, app_user);
    end loop;

    -- Made once. A second run leaves the policy that is there, so that a policy somebody
    -- changed by hand is found by the check at the start rather than quietly written over.
    if not exists (
        select 1 from pg_policy
        where polrelid = the_table and polname = 'framework_customer'
    ) then
        execute format(
            'create policy framework_customer on %s '
            'using (customer_ref = nullif(current_setting(''framework.customer_ref'', true), '''')) '
            'with check (customer_ref = nullif(current_setting(''framework.customer_ref'', true), ''''))',
            the_table);
    end if;

    -- With one user for everything, a migration has to be able to change rows that the
    -- policy above hides from it, and the client has to be able to read the tables of the
    -- framework before the customer is known. Each says which it is doing, and this policy
    -- is what listens. It exists in both modes and answers false in the other, because
    -- `framework_is_migration()` reads the mode first: one policy, and no table that has
    -- one shape here and another there.
    if not exists (
        select 1 from pg_policy
        where polrelid = the_table and polname = 'framework_one_user'
    ) then
        execute format(
            'create policy framework_one_user on %s to %I '
            'using (framework_is_migration()) with check (framework_is_migration())',
            the_table, current_user);
    end if;
end
$$;

-- A table that belongs to no customer, such as the currencies.
--
-- It gives **reading** and nothing else. A table of this kind is reference data, and a
-- service that has to write one says so itself, with a grant of its own that a reader of
-- the migration can see. The other way round — handing out writing by default and taking
-- it back where it is not wanted — is the kind of permission nobody later remembers to
-- take back.
create or replace function framework_share(table_name text) returns void
language plpgsql
as $$
declare
    the_table regclass;
begin
    the_table := to_regclass(table_name);
    if the_table is null then
        raise exception 'framework_share: there is no table called %', table_name;
    end if;
    execute format('grant select on %s to %I', the_table, framework_user('app'));
end
$$;

revoke execute on function framework_protect(text) from public;
revoke execute on function framework_share(text) from public;

create or replace function framework_internal(table_name text, app_may text) returns void
language plpgsql
as $$
declare
    the_table regclass;
    app_user text;
    framework_user_name text;
begin
    if app_may not in ('none', 'read', 'write') then
        raise exception
            'framework_internal: app may none, read or write, and not %', app_may;
    end if;

    the_table := to_regclass(table_name);
    if the_table is null then
        raise exception 'framework_internal: there is no table called %', table_name;
    end if;

    -- `app` is held to its customer whatever it may do, so a table it can reach has to
    -- have one. Without the column the policy below compares against nothing and the
    -- table is then invisible to `app` for ever, which is a worse answer than a refusal
    -- here: the first is found in production and the second is found now.
    if app_may <> 'none' and not exists (
        select 1 from pg_attribute a
        where a.attrelid = the_table and a.attname = 'customer_ref'
          and a.attnum > 0 and not a.attisdropped and a.attnotnull
    ) then
        raise exception
            'framework_internal: % has no customer_ref that refuses null, so app cannot '
            'be held to its customer in it.', table_name;
    end if;

    app_user := framework_user('app');
    framework_user_name := framework_user('framework');

    execute format('alter table %s enable row level security', the_table);
    execute format('alter table %s force row level security', the_table);

    -- `framework` sees every customer here, and only here. That is the whole reason this
    -- user exists: the access table has to be read before the customer of the request is
    -- known, and a user held to a customer cannot answer which customers there are.
    execute format(
        'grant select, insert, update, delete on %s to %I', the_table, framework_user_name);
    if not exists (
        select 1 from pg_policy where polrelid = the_table and polname = 'framework_all'
    ) then
        execute format(
            'create policy framework_all on %s to %I using (true) with check (true)',
            the_table, framework_user_name);
    end if;


    -- With one user for everything, the client says `framework.internal` when it is
    -- reading a table of the framework, and a migration says `framework.migration`. This
    -- policy is what listens, and it answers false in the other mode because both
    -- functions read the mode first.
    if not exists (
        select 1 from pg_policy where polrelid = the_table and polname = 'framework_one_user'
    ) then
        execute format(
            'create policy framework_one_user on %s to %I '
            'using (framework_is_migration() or framework_is_internal()) '
            'with check (framework_is_migration() or framework_is_internal())',
            the_table, current_user);
    end if;

    if app_may = 'none' then
        -- Said and not left out: a table of the framework with no grant to `app` is one
        -- `app` cannot reach, and `revoke` makes that true even where something granted
        -- it earlier.
        execute format(
            'revoke select, insert, update, delete on %s from %I', the_table, app_user);
        return;
    end if;

    if app_may = 'read' then
        execute format('grant select on %s to %I', the_table, app_user);
    else
        execute format(
            'grant select, insert, update, delete on %s to %I', the_table, app_user);
    end if;

    -- The same expression as `framework_protect` uses, and for the same reason: `app` is
    -- held to the customer that was set in this transaction, here as everywhere else.
    if not exists (
        select 1 from pg_policy where polrelid = the_table and polname = 'framework_app'
    ) then
        execute format(
            'create policy framework_app on %s to %I '
            'using (customer_ref = nullif(current_setting(''framework.customer_ref'', true), '''')) '
            'with check (customer_ref = nullif(current_setting(''framework.customer_ref'', true), ''''))',
            the_table, app_user);
    end if;

    -- With one user for everything, the client says `framework.internal` when it is
    -- reading a table of the framework, and a migration says `framework.migration`. This
    -- policy is what listens, and it answers false in the other mode because both
    -- functions read the mode first.
    if not exists (
        select 1 from pg_policy where polrelid = the_table and polname = 'framework_one_user'
    ) then
        execute format(
            'create policy framework_one_user on %s to %I '
            'using (framework_is_migration() or framework_is_internal()) '
            'with check (framework_is_migration() or framework_is_internal())',
            the_table, current_user);
    end if;
end
$$;

