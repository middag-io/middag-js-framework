/** The rules of a note. This folder imports `@middag-io/framework` and nothing else. */
import { AppError, defineEvent } from "@middag-io/framework";

/** A note belongs to one customer, and to no other. */
export interface Note {
  id: string;
  text: string;
  customerRef: string;
  createdAt: string;
}

/**
 * What the rules need of whoever keeps the notes. The customer is part of the question,
 * and not something the caller checks afterwards: a store cannot answer the note of
 * another customer even by mistake.
 */
export interface Notes {
  put(note: Note): Promise<void>;
  byId(id: string, customerRef: string): Promise<Note | null>;
}

/** Said once a note exists. Another module listens to it without importing this one. */
export const noteCreated = defineEvent<{ noteId: string; customerRef: string }>("note_created");

/** The longest a note may be. */
export const MAX_TEXT = 500;

/** Writes a note of this customer. */
export async function writeNote(
  notes: Notes,
  made: { id: string; text: string; customerRef: string; createdAt: Date },
): Promise<Note> {
  const text = made.text.trim();
  if (text.length === 0 || text.length > MAX_TEXT) {
    throw new AppError({
      kind: "invalid",
      code: "validation_error",
      message: "A note has between 1 and 500 characters",
      fields: ["text"],
    });
  }
  const note: Note = {
    id: made.id,
    text,
    customerRef: made.customerRef,
    createdAt: made.createdAt.toISOString(),
  };
  await notes.put(note);
  return note;
}

/**
 * The note of this customer. One of another customer answers the same as one that is not
 * there, so nobody learns which ids exist by asking.
 */
export async function readNote(notes: Notes, id: string, customerRef: string): Promise<Note> {
  const note = await notes.byId(id, customerRef);
  if (note === null) {
    throw new AppError({ kind: "not_found", code: "note_not_found", message: "Not found" });
  }
  return note;
}
