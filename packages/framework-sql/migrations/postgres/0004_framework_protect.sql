-- The second barrier: the two functions a migration of the project calls.
--
-- `framework_protect` is for a table of a customer, and `framework_share` for one that
-- belongs to nobody in particular. Both give the user of the service what it needs, and
-- neither is told its name: they ask `framework_user()`.

create function framework_protect(table_name text) returns void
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
end
$$;

-- A table that belongs to no customer, such as the currencies.
--
-- It gives **reading** and nothing else. A table of this kind is reference data, and a
-- service that has to write one says so itself, with a grant of its own that a reader of
-- the migration can see. The other way round — handing out writing by default and taking
-- it back where it is not wanted — is the kind of permission nobody later remembers to
-- take back.
create function framework_share(table_name text) returns void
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
