-- The tables of the framework, and what `app` may do with each of them.
--
-- `framework_protect` is for a table of the project: one user, one policy, the customer of
-- the transaction. A table of the framework is read by **two** users for different reasons.
-- `framework` reads the rows of every customer, because it answers questions asked before
-- anybody knows which customer this is — who may act for whom, of
-- `middag-io/middag-js-framework#19`, is exactly that. `app` is the user of the routes and
-- never leaves its customer.
--
-- **There is no default for what `app` may do.** Each table says it where the migration is
-- read, because the answer is different for each one and guessing it either hands out a
-- write nobody asked for or takes away a read something needs. A table that `app` may not
-- touch at all says `none`, which is a sentence somebody wrote and not a silence.
create function framework_internal(table_name text, app_may text) returns void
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

revoke execute on function framework_internal(text, text) from public;

-- **The framework does not call this on its own tables here, and cannot.** The runner
-- applies the files of the framework, then writes the users, then the files of the
-- project: a file of the framework that asked `framework_user()` would be asking before
-- anybody had been told. `framework_customer_access` of
-- `middag-io/middag-js-framework#19` is given `read` at the moment the users become
-- known, which is where that knowledge first exists.
