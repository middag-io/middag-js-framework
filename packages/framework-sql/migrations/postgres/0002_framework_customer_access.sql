-- Who may act for which customer.
--
-- It is read **before** a context exists, because the customer of the request is exactly
-- what it decides, so it is read by the user `framework` and never by `app`. The table of
-- the framework that `app` may not write is the point: a route that could write here would
-- be a route that can give itself access to a customer it has none of.
--
-- One row for each pair. A customer above another — a reseller that sees the customers
-- below it — is one more row for the same person, and there is no other rule of hierarchy.
-- `middag-io/middag-js-framework#18` adds the call to `framework_internal(…, 'read')` that
-- says what `app` may do with it; until that lands the table has no policy, and
-- `middag-io/middag-js-framework#17` refuses to start a service over a table with none.
create table framework_customer_access (
    actor_type text not null,
    actor_id text not null,
    customer_ref text not null,
    since timestamptz not null default now(),
    -- Empty means it does not end. A row that ended is kept: `revoke` removes it, and what
    -- is here says only the present, as the issue asks.
    until timestamptz,
    constraint framework_customer_access_key primary key (actor_type, actor_id, customer_ref),
    constraint framework_customer_access_actor_type check (actor_type <> ''),
    constraint framework_customer_access_actor_id check (actor_id <> ''),
    constraint framework_customer_access_customer_ref check (customer_ref <> ''),
    constraint framework_customer_access_until check (until is null or until > since)
);
