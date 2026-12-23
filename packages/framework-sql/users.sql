-- The four users of one database, made once for each environment, before the first
-- migration. The administrator of the database runs it with psql:
--
--   psql "$DATABASE_ADMIN_URL" -f users.sql
--   psql "$DATABASE_ADMIN_URL" -f users.sql -v app=shop_app -v framework=shop_framework \
--       -v across=shop_across -v owner=shop_owner
--
-- | User        | Reads and writes                                                    |
-- | ----------- | ------------------------------------------------------------------- |
-- | `app`       | The tables of the project and of the framework, only the rows of the |
-- |             | customer that was set                                                |
-- | `framework` | The tables of the framework, of every customer                       |
-- | `across`    | Every table, of every customer. Only for `customers.across()`        |
-- | the owner   | Creates and changes the tables, in the migrations. Never the service |
--
-- The names are variables because a user in Postgres belongs to the whole server, and two
-- services on one server may not share one. Running it again changes nothing.
--
-- It makes no password. The `README.md` shows `\password`, which does not put one in a
-- file, in a history, or in the log of the server.

\set ON_ERROR_STOP on

\if :{?app}
\else
  \set app app
\endif
\if :{?framework}
\else
  \set framework framework
\endif
\if :{?across}
\else
  \set across across
\endif
\if :{?owner}
\else
  \set owner owner
\endif

-- Who runs this has to own the database.
--
-- For anybody else, taking `connect` away from `public` is only a warning of Postgres, and
-- everybody goes on connecting. The script would then end green and leave the database
-- open, which is the worst of the three ways this can go.
do $$
begin
  if not exists (
    select 1 from pg_database d join pg_roles r on r.oid = d.datdba
    where d.datname = current_database() and pg_has_role(current_user, r.oid, 'MEMBER')
  ) then
    raise exception
      'users.sql is run by the owner of the database %, and % does not own it',
      current_database(), current_user;
  end if;
end
$$;

-- The four roles, made only where they are not there yet.
--
-- `nobypassrls` is written, and it is writing and not a guard. Measured on Postgres 17: a
-- role made by an administrator that has `BYPASSRLS` comes out without it, because that is
-- the default of `create role` whoever runs it. The word says what these users are for at
-- the place they are made; what actually holds the line is the check below, which reads
-- the catalogue on every run and stops when one of them has it.
select format('create role %I login nobypassrls', name)
from (values (:'app'), (:'framework'), (:'across'), (:'owner')) as wanted(name)
where not exists (select 1 from pg_roles where rolname = wanted.name)
\gexec

-- A second run reads what is there instead of trusting what it made.
--
-- An administrator without the attribute cannot take `BYPASSRLS` off a role that has it,
-- so finding one is the end of the road and not something to fix along the way: a user
-- that bypasses row-level security makes the second barrier a decoration.
--
-- The check is written as a statement that **builds** the failure, because psql does not
-- put a variable inside `$$ ... $$`: with no row there is nothing to run, and with one
-- there is exactly one command, which raises.
select format(
  'do $raise$ begin raise exception %s; end $raise$',
  quote_literal(
    'these users bypass row-level security, and the barrier would be a decoration: ' ||
    string_agg(rolname, ', ' order by rolname)
  )
)
from pg_roles
where rolname in (:'app', :'framework', :'across', :'owner') and rolbypassrls
having count(*) > 0
\gexec

-- None of the four belongs to a role somebody else made.
--
-- Membership carries everything the other role may do, so a user of ours inside a role of
-- the provider reads whatever that role reads. `pg_monitor` and the like are exactly that,
-- and a managed database hands them out without being asked.
select format(
  'do $raise$ begin raise exception %s; end $raise$',
  quote_literal(
    'a user of the framework belongs to another role: ' ||
    string_agg(format('%s is in %s', member.rolname, held.rolname), ', ')
  )
)
from pg_auth_members m
join pg_roles member on member.oid = m.member
join pg_roles held on held.oid = m.roleid
where member.rolname in (:'app', :'framework', :'across', :'owner')
having count(*) > 0
\gexec

-- Nobody connects to this database by being nobody in particular.
select format('revoke connect on database %I from public', current_database())
\gexec

select format('grant connect on database %I to %I', current_database(), name)
from (values (:'app'), (:'framework'), (:'across'), (:'owner')) as wanted(name)
\gexec

-- And the last word is what the catalogue says, not what the commands above returned.
--
-- This is the line that makes the first check worth having: run by somebody who does not
-- own the database, the `revoke` above says `WARNING` and carries on, and only reading the
-- catalogue afterwards tells the two apart.
do $$
begin
  if has_database_privilege('public', current_database(), 'connect') then
    raise exception
      'public still connects to %, so the revoke did not hold', current_database();
  end if;
end
$$;

\echo 'users.sql: the four users are there, and public no longer connects.'
