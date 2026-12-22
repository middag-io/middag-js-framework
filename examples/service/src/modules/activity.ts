/**
 * Writes a line for each note. It does not import the module of the notes: the event is
 * of the domain, and that is all this needs to know.
 */
import { on } from "@middag-io/framework";
import type { Module } from "@middag-io/framework";
import type { Route } from "@middag-io/framework-hono";
import { noteCreated } from "../domain/notes.js";

export function activityModule(): Module<Route> {
  return {
    name: "activity",
    listeners: [
      on(noteCreated, async ({ noteId, customerRef }, context) => {
        context.log.log("info", "note_created", { noteId, customerRef });
      }),
    ],
  };
}
