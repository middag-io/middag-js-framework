/** The rules, with no HTTP anywhere: this is what the domain is for. */
import { isAppError } from "@middag-io/framework";
import type { AppError } from "@middag-io/framework";
import { expect, test } from "vitest";
import { memoryNotes } from "../src/data/memory.js";
import { MAX_TEXT, noteCreated, readNote, writeNote } from "../src/domain/notes.js";

const AT = new Date("2026-12-22T10:30:00.000Z");

function refusedBy(work: Promise<unknown>): Promise<AppError> {
  return work.then(
    () => {
      throw new Error("it answered where it had to refuse");
    },
    (error: unknown) => {
      expect(isAppError(error)).toBe(true);
      return error as AppError;
    },
  );
}

test("a note that was written can be read by its customer", async () => {
  const notes = memoryNotes();
  const made = await writeNote(notes, {
    id: "note-1",
    text: "  the first note  ",
    customerRef: "c1",
    createdAt: AT,
  });

  // The text is kept without the spaces around it, and the date as ISO.
  expect(made).toEqual({
    id: "note-1",
    text: "the first note",
    customerRef: "c1",
    createdAt: "2026-12-22T10:30:00.000Z",
  });
  expect(await readNote(notes, "note-1", "c1")).toEqual(made);
});

test("the note of another customer answers the same as one that is not there", async () => {
  const notes = memoryNotes();
  await writeNote(notes, { id: "note-1", text: "mine", customerRef: "c1", createdAt: AT });

  const ofAnother = await refusedBy(readNote(notes, "note-1", "c2"));
  const ofNobody = await refusedBy(readNote(notes, "note-404", "c1"));

  // The same code and the same message: asking does not say which ids exist.
  expect(ofAnother.kind).toBe("not_found");
  expect(ofAnother.code).toBe(ofNobody.code);
  expect(ofAnother.message).toBe(ofNobody.message);
  expect(ofAnother.toJSON()).toEqual(ofNobody.toJSON());
});

test("the store never answers the note of another customer", async () => {
  const notes = memoryNotes();
  await writeNote(notes, { id: "note-1", text: "mine", customerRef: "c1", createdAt: AT });
  expect(await notes.byId("note-1", "c2")).toBeNull();
  expect(await notes.byId("note-1", "c1")).not.toBeNull();
});

test("a note that is empty, or only spaces, or too long, is refused", async () => {
  const notes = memoryNotes();
  for (const text of ["", "   ", "\n", "a".repeat(MAX_TEXT + 1)]) {
    const error = await refusedBy(
      writeNote(notes, { id: "note-1", text, customerRef: "c1", createdAt: AT }),
    );
    expect(error.kind).toBe("invalid");
    expect(error.code).toBe("validation_error");
    expect(error.fields).toEqual(["text"]);
  }
  const longest = "a".repeat(MAX_TEXT);
  expect(
    (await writeNote(notes, { id: "note-2", text: longest, customerRef: "c1", createdAt: AT }))
      .text,
  ).toHaveLength(MAX_TEXT);
});

test("what the store was given cannot be changed through it afterwards", async () => {
  const notes = memoryNotes();
  const made = await writeNote(notes, {
    id: "note-1",
    text: "mine",
    customerRef: "c1",
    createdAt: AT,
  });
  made.text = "changed";
  expect((await readNote(notes, "note-1", "c1")).text).toBe("mine");
});

test("the event of the domain is named once, and it is what another module listens to", () => {
  expect(noteCreated.name).toBe("note_created");
});
