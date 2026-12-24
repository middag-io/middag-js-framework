-- `across` gets its permission and its policy, which is what makes `customers.across()`
-- answer anything at all.
--
-- `middag-io/middag-js-framework#18` asks for it in those words — "`framework_protect()`
-- and `framework_share()` give `across` its permission and its policy" — and nothing did
-- it. Measured on Postgres 17, on a database the framework itself had just made, with the
-- three users apart:
--
--     error: permission denied for table note
--
-- `users.sql` writes `across` and grants it `connect`, and from there the table above says
-- "Every table, of every customer". It reached no table of any customer. Had the grant
-- been there, the answer would have been the other failure of the pair and the quieter
-- one: `across` is `nobypassrls` and is not the owner, so `framework_customer` holds it to
-- `framework.customer_ref` like anybody else — a query **across every customer** that
-- comes back with the rows of one, which reads exactly like a right answer.
--
-- Both halves are here, and they are one thing: the grant without the policy reads
-- nothing, and the policy without the grant is refused before it is asked.
--
-- The three functions are replaced and not edited. `0004`, `0005` and `0006` are released,
-- their SHA-256 are in `contracts/migrations.json`, and a database that already ran one
-- cannot be asked to run it again.

-- What `across` gets on one table, in one place, because three functions give it and a
-- fourth has to go back over the tables that were protected before this file existed.
--
-- **Only where `across` is a user of its own.** With one user for everything the three
-- names are one role, and a policy `using (true)` for that name would be the barrier gone
-- for the service itself — the exact hole this release is about. The names are compared
-- and not the mode: what matters is whether granting this gives something to the user of
-- the routes.
create function framework_across_on(the_table regclass) returns void
language plpgsql
as $$
declare
    across_user text;
begin
    across_user := framework_user('across');
    if across_user = framework_user('app') then
        return;
    end if;

    execute format(
        'grant select, insert, update, delete on %s to %I', the_table, across_user);

    if not exists (
        select 1 from pg_policy where polrelid = the_table and polname = 'framework_across'
    ) then
        execute format(
            'create policy framework_across on %s to %I using (true) with check (true)',
            the_table, across_user);
    end if;
end
$$;

revoke execute on function framework_across_on(regclass) from public;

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
        if framework_user('across') <> app_user then
            execute format(
                'grant usage, select on sequence %s to %I', owned.name,
                framework_user('across'));
        end if;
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

    perform framework_across_on(the_table);
end
$$;

-- A table that belongs to no customer, such as the currencies.
--
-- It gives **reading** and nothing else, and now to both users that read: `app`, held to
-- its customer everywhere else and not here because there is no customer here, and
-- `across`, which would otherwise be refused on the one kind of table that has nothing to
-- do with customers at all.
create or replace function framework_share(table_name text) returns void
language plpgsql
as $$
declare
    the_table regclass;
    across_user text;
begin
    the_table := to_regclass(table_name);
    if the_table is null then
        raise exception 'framework_share: there is no table called %', table_name;
    end if;
    execute format('grant select on %s to %I', the_table, framework_user('app'));
    across_user := framework_user('across');
    if across_user <> framework_user('app') then
        execute format('grant select on %s to %I', the_table, across_user);
    end if;
end
$$;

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

    -- **And the policy only where `framework` is a user of its own.** With one user for
    -- everything the two names are one role, and `using (true)` for that name is the user
    -- of the routes reading every customer's rows of this table, with no mark and no
    -- question asked. `middag-io/middag-js-framework#18` says what that mode costs and
    -- what it does not: the tables of the framework open **by a mark**, which is the
    -- `framework_one_user` policy below, and this one is not part of the bargain.
    --
    -- The grant above stays: in that mode the one user is also the framework user, and a
    -- policy it cannot pass on a table it may not touch is two refusals for one rule.
    if framework_user_name <> app_user and not exists (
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

    -- A table of the framework is a table, and `across` is "every table, of every
    -- customer". A job that counts what a service holds and had to skip the framework's
    -- own tables would be answering about a part of it and saying the whole.
    perform framework_across_on(the_table);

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
end
$$;

revoke execute on function framework_protect(text) from public;
revoke execute on function framework_share(text) from public;
revoke execute on function framework_internal(text, text) from public;

-- Everything that can only be done once the names of the users are known.
--
-- A file of the framework cannot do any of it. The runner applies the files of the
-- framework, **then** writes the users, then the files of the project: anything here that
-- asked `framework_user()` while this file was being applied would be asking before
-- anybody had been told. So the work is written here, as a function, and the runner calls
-- it at the one moment the knowledge exists — which is what `0005` said would happen and
-- what nothing did.
--
-- Measured on Postgres 17, on a database this framework had just made:
--
--     framework_customer_access rls=false forced=false policies=- app=false fw=false
--
-- No row-level security, no policy, and no grant to anybody. The user `framework` exists
-- for that one table — `middag-io/middag-js-framework#19` reads it before the customer of
-- the request is known — and could not read a row of it. The second barrier was not weak
-- there; the table was not behind it and not reachable either.
create function framework_settle() returns void
language plpgsql
as $$
declare
    found record;
begin
    -- The access table of `middag-io/middag-js-framework#19`. `read` and not `write`:
    -- `app` asks which customers a person may use, and who may use what is written by the
    -- framework and never by the routes.
    if to_regclass('framework_customer_access') is not null then
        perform framework_internal('framework_customer_access', 'read');
    end if;

    -- And back over the tables that were protected before this file existed. A database
    -- upgraded to here and never looked at again would have `across` on every table made
    -- afterwards and on none of the ones it already had, which is the kind of half that
    -- is never noticed until a job answers about a part of the data and says the whole.
    --
    -- A table shared by `framework_share` carries no policy of ours and cannot be found
    -- this way. It is reference data, read by everybody, and the `README.md` says to run
    -- `framework_share` again for one made before this release.
    for found in
        select distinct polrelid::regclass as name
        from pg_policy
        where polname in ('framework_customer', 'framework_all')
    loop
        perform framework_across_on(found.name);
    end loop;
end
$$;

revoke execute on function framework_settle() from public;
