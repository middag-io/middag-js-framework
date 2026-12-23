/** Notes in memory. middag-io/middag-js-framework#20 puts the same interface over a database. */
import type { Note, Notes } from "../domain/notes.js";

/**
 * The key is the customer and the id, and not the id alone.
 *
 * Ids are the project's to choose, and nothing says they are unique across customers: a
 * note `n1` of one school and a note `n1` of another are two notes. Keyed by the id alone,
 * the second write quietly replaces the first, and the customer that lost its note is not
 * the one that wrote over it. It was keyed that way until the same promises were asked of
 * this store and of the one over a database, which has the customer in its primary key.
 */
function keyOf(customerRef: string, id: string): string {
  return `${customerRef}\u0000${id}`;
}

export function memoryNotes(): Notes {
  const kept = new Map<string, Note>();
  return {
    put: async (note) => {
      kept.set(keyOf(note.customerRef, note.id), { ...note });
    },
    byId: async (id, customerRef) => {
      // The customer is part of the question: another one is told nothing at all.
      const note = kept.get(keyOf(customerRef, id));
      return note === undefined ? null : { ...note };
    },
  };
}
