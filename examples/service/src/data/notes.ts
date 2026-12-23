/**
 * The same notes, in a database.
 *
 * The domain does not change: `Notes` is its interface and this is one more implementation
 * of it. What a project writes is this file; the rules above it never learn that a database
 * exists, which is what lets the same tests run over memory, Postgres and D1.
 *
 * **The customer is part of the question and never checked afterwards.** It is in the
 * primary key, in the filter of middag-io/middag-js-framework#15 that enters every query
 * by itself, and on Postgres in the policy of middag-io/middag-js-framework#17 underneath.
 * Three readings of the same rule, and the one here is the one a reader of this file sees.
 */
import type { Database, Generated, Selectable } from "@middag-io/framework-sql";
import type { Note, Notes } from "../domain/notes.js";

/** The tables this example has, as Kysely reads them. */
export interface Tables {
  note: {
    customer_ref: string;
    id: string;
    text: string;
    created_at: Generated<Date>;
  };
}

/** One row, as it comes back. */
type Row = Selectable<Tables["note"]>;

function noteOf(row: Row): Note {
  return {
    id: row.id,
    text: row.text,
    customerRef: row.customer_ref,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export function databaseNotes(database: Database<Tables>): Notes {
  return {
    put: async (note) => {
      await database.run(
        database.query.insertInto("note").values({
          customer_ref: note.customerRef,
          id: note.id,
          text: note.text,
          created_at: new Date(note.createdAt),
        }),
      );
    },

    byId: async (id, customerRef) => {
      // `customerRef` is written here as well as filtered for. It costs nothing, it is what
      // a reader of this file sees, and on D1 — where there is no second barrier — the
      // filter is the whole protection and a query that names what it wants is worth more.
      const rows = await database.run(
        database.query
          .selectFrom("note")
          .selectAll()
          .where("id", "=", id)
          .where("customer_ref", "=", customerRef),
      );
      const row = rows[0];
      return row === undefined ? null : noteOf(row as Row);
    },
  };
}
