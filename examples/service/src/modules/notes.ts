/** The routes of the notes. It receives what it needs, and finds nothing by itself. */
import { AppError } from "@middag-io/framework";
import type { Clock, Events, Ids, Module } from "@middag-io/framework";
import { reply, route } from "@middag-io/framework-hono";
import type { Route } from "@middag-io/framework-hono";
import { z } from "zod";
import { MAX_TEXT, noteCreated, readNote, writeNote } from "../domain/notes.js";
import type { Notes } from "../domain/notes.js";

export function notesModule(given: {
  notes: Notes;
  clock: Clock;
  ids: Ids;
}): (events: Events) => Module<Route> {
  return (events) => {
    const create = route({
      method: "POST",
      path: "/v1/notes",
      access: "authenticated",
      body: z.strictObject({ text: z.string().min(1).max(MAX_TEXT) }),
      run: async ({ body }, context) => {
        const customerRef = ofCustomer(context.customerRef);
        const note = await writeNote(given.notes, {
          id: given.ids.next(),
          text: body.text,
          customerRef,
          createdAt: given.clock.now(),
        });
        await events.emit(noteCreated, { noteId: note.id, customerRef }, context);
        return reply(201, note);
      },
    });

    const read = route({
      method: "GET",
      path: "/v1/notes/:id",
      access: "authenticated",
      params: z.object({ id: z.string().min(1) }),
      run: async ({ params }, context) =>
        readNote(given.notes, params.id, ofCustomer(context.customerRef)),
    });

    return { name: "notes", routes: [create, read] };
  };
}

/** A closed route of this service always acts for a customer. */
function ofCustomer(customerRef: string | null): string {
  if (customerRef === null) {
    throw new AppError({ kind: "internal", code: "no_customer", message: "No customer" });
  }
  return customerRef;
}
