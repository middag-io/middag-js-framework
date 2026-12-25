-- The notes of the example.
--
-- `customer_ref` is in the primary key and not only beside it. That is the shape
-- middag-io/middag-js-framework#17 asks of every table a customer owns, and it is what
-- makes a foreign key to this table able to carry the customer on both sides: without it,
-- a row of one customer can point at a row of another, and `on delete cascade` then
-- removes data from a customer who never did anything — measured on Postgres 17.
create table note (
    customer_ref text not null,
    id text not null,
    text text not null,
    created_at timestamptz not null,
    constraint note_key primary key (customer_ref, id),
    constraint note_text check (text <> '' and length(text) <= 500)
);

-- The second barrier. `framework_protect` of middag-io/middag-js-framework#17 turns on
-- row-level security, forces it, writes the policy of the customer and gives the user of
-- the service what it needs — and without this line the start of
-- middag-io/middag-js-framework#18 refuses to serve from this database at all, which is
-- the whole promise of that issue and is now true of a service and not only of a function.
select framework_protect('note');
