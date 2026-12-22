/** Notes in memory. middag-io/middag-js-framework#20 puts the same interface over a database. */
import type { Note, Notes } from "../domain/notes.js";

export function memoryNotes(): Notes {
  const kept = new Map<string, Note>();
  return {
    put: async (note) => {
      kept.set(note.id, { ...note });
    },
    byId: async (id, customerRef) => {
      const note = kept.get(id);
      // The customer is part of the question: another one is told nothing at all.
      if (note === undefined || note.customerRef !== customerRef) return null;
      return { ...note };
    },
  };
}
