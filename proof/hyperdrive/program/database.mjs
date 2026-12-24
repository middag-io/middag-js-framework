/**
 * The database, from the host: what the proof makes in it, what it reads back, and what
 * it counts.
 *
 * This is the **host** of the proof and not the thing being proved: it uses `pg` from
 * the repository to make a table and to count connections, the way a person with `psql`
 * would. What is being proved is what the Worker does, and the Worker reaches the
 * database only through the packed packages.
 *
 * The address is a credential. It is given to `pg` and to nothing else: it is never
 * written to a file, never put on a command line, and never in a line of output.
 */
import pg from "pg";

/** Opens, asks, closes. One connection for one question, because this is a tool. */
async function asking(address, sql, values = []) {
  const client = new pg.Client({ connectionString: address });
  await client.connect();
  try {
    return await client.query(sql, values);
  } finally {
    await client.end();
  }
}

/** Every table of the schema the address points at. Filtering by prefix is the caller's. */
export async function tablesThere(address) {
  const answered = await asking(
    address,
    "select table_name from information_schema.tables where table_schema = current_schema()",
  );
  return answered.rows.map((row) => row.table_name);
}

/**
 * The one table of a run, with invented data in it. `#27` says the proof makes nothing
 * but invented data, and this is all of it: a note, a customer that does not exist, and
 * the time it was written.
 */
export async function makeNotes(address, name) {
  await asking(
    address,
    `create table ${name} (
       id bigserial primary key,
       customer text not null,
       text text not null,
       written timestamptz not null default now()
     )`,
  );
  await asking(address, `insert into ${name} (customer, text) values ($1, $2), ($3, $4)`, [
    "a-customer-that-does-not-exist",
    "a note of the proof",
    "another-customer-that-does-not-exist",
    "another note of the proof",
  ]);
  return name;
}

/** Removes exactly these tables, each by its own name. */
export async function dropTables(address, names) {
  for (const name of names) await asking(address, `drop table if exists ${name}`);
}

/**
 * How many connections the database itself counts for a name. Read from the database and
 * never from what the Worker believes it opened: the whole question of the second check
 * of the proof is whether something between the two is holding connections.
 */
export async function connectionsCounted(address, application) {
  const answered = await asking(
    address,
    "select count(*)::int as how_many from pg_stat_activity where application_name = $1",
    [application],
  );
  return answered.rows[0]?.how_many ?? 0;
}
