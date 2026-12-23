-- The same table on D1. The times are text in SQLite, written as ISO-8601 in UTC by the
-- client, so that a string comparison is a comparison of times.
--
-- There is no second barrier here: on D1 the filter is the whole protection, and the
-- `README.md` of the package says so where it presents D1.
create table framework_customer_access (
    actor_type text not null,
    actor_id text not null,
    customer_ref text not null,
    since text not null,
    until text,
    primary key (actor_type, actor_id, customer_ref),
    constraint framework_customer_access_actor_type check (actor_type <> ''),
    constraint framework_customer_access_actor_id check (actor_id <> ''),
    constraint framework_customer_access_customer_ref check (customer_ref <> ''),
    constraint framework_customer_access_until check (until is null or until > since)
);
