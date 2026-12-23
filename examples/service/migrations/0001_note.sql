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

-- `select framework_protect('note');` belongs here and is not here yet: the function is of
-- middag-io/middag-js-framework#17, which is being written. It lands with that issue, and
-- until then this example has the filter and not the second barrier. It is written down
-- rather than left out quietly, because a table a customer owns and no policy guards is
-- exactly what #17 refuses to start a service over.
