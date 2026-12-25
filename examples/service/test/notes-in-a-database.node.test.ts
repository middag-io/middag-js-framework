/**
 * The notes of the example, over a real database.
 *
 * The domain does not change and neither does its interface: what is proved here is that
 * the same `Notes` answers the same things with a database underneath. The rules above it
 * are tested in `domain.test.ts` and know nothing about any of this.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createContext } from "@middag-io/framework";
import { memoryLogger } from "@middag-io/framework/testing";
import { verdictOn, whyItFailed } from "../../../packages/framework-sql/test/support/needs.js";
import { ask } from "../../../packages/framework-sql/test/support/postgres.js";
import {
  credentials,
  servedDatabase,
} from "../../../packages/framework-sql/test/support/served.js";
import { closePools, openPostgres } from "../../../packages/framework-sql/src/postgres.js";
import type { Notes } from "../src/domain/notes.js";
import { memoryNotes } from "../src/data/memory.js";
import { databaseNotes } from "../src/data/notes.js";
import type { Tables } from "../src/data/notes.js";

// Not this file's own doing: the suite grew with the second barrier, and closing a pool
// and dropping a database under load no longer fits in the ten seconds a hook is given by
// default. The limit is of the file, named once, so that a loaded machine does not read as
// a test that found something.
const SLOW = 60_000;
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });

const address = process.env["TEST_POSTGRES_URL"];
const verdict = verdictOn(address !== undefined, process.env["CI"] === "true");

test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

const A = "school-a";
const B = "school-b";

function aNote(id: string, customerRef: string) {
  return { id, text: `the note ${id}`, customerRef, createdAt: "2026-12-23T12:00:00.000Z" };
}

/**
 * What every store of notes has to do, whatever is underneath. It is one function so that
 * memory and the database are held to the same promises and not to two sets of them.
 */
function holdsTheSamePromises(name: string, make: () => Promise<Notes> | Notes): void {
  describe(name, () => {
    let notes: Notes;
    beforeEach(async () => {
      notes = await make();
    });

    test("a note comes back as it went in", async () => {
      await notes.put(aNote("n1", A));
      expect(await notes.byId("n1", A)).toEqual(aNote("n1", A));
    });

    test("a note that is not there is null and not an error", async () => {
      expect(await notes.byId("nobody", A)).toBeNull();
    });

    test("the note of another customer is null, exactly as one that does not exist", async () => {
      // Not an error, and not a different answer: a customer that asks for a note of
      // another one learns nothing at all, not even that it is there.
      await notes.put(aNote("n1", B));
      expect(await notes.byId("n1", A)).toBeNull();
      expect(await notes.byId("n1", A)).toEqual(await notes.byId("nobody", A));
    });

    test("two customers may hold the same id without meeting", async () => {
      await notes.put(aNote("same", A));
      await notes.put(aNote("same", B));
      expect((await notes.byId("same", A))?.customerRef).toBe(A);
      expect((await notes.byId("same", B))?.customerRef).toBe(B);
    });
  });
}

holdsTheSamePromises("notes in memory", () => memoryNotes());

describe.skipIf(verdict !== "run")("notes in Postgres", () => {
  let served: Awaited<ReturnType<typeof servedDatabase>>;
  let notes: Notes;

  beforeAll(async () => {
    // The migration of the example, applied by the runner, as a deploy applies it — and
    // not read into one statement by this test. What it has to prove includes the line
    // `select framework_protect('note')`, and a path that skipped the runner would be
    // proving a database no deploy makes.
    served = await servedDatabase({
      "0001_note.sql": readFileSync("examples/service/migrations/0001_note.sql", "utf8"),
    });
    const store = await openPostgres<Tables>({ ...credentials(served), timeoutMs: 5_000 });

    /**
     * One `Notes` for one customer, built per call.
     *
     * This is the shape middag-io/middag-js-framework#20 asks of the example: the client
     * comes from the context, so what a module is given is a **way to make** a `Notes` and
     * never a `Notes` that was made once. Written the other way, the store would have to
     * hand out a database of no customer — and the user of the routes, held by the policy,
     * reads nothing at all through one of those.
     *
     * The cast is the seam between the package read by its name, which is how the example
     * reads it, and `src`, which is how this test reads `openPostgres`. `Statement` is
     * branded by a `unique symbol` that is not exported, so the two are different types on
     * purpose: that is what stops a step of one client being given to another.
     */
    const forOne = (customerRef: string): Notes =>
      databaseNotes(
        store.customers.for(
          createContext({
            requestId: `notes-${customerRef}`,
            origin: "job",
            log: memoryLogger(),
            customerRef,
            actor: { type: "system", id: "the-tests" },
          }),
        ) as unknown as Parameters<typeof databaseNotes>[0],
      );

    notes = {
      put: (note) => forOne(note.customerRef).put(note),
      byId: (id, customerRef) => forOne(customerRef).byId(id, customerRef),
    };
  });

  afterAll(async () => {
    // The pool is kept by address for the whole process, so it outlives this file unless
    // it is closed. Dropping the database underneath an open pool ends its connections
    // from the other side, and `pg` then reports `Connection terminated unexpectedly`
    // with no test to attach it to — which is how this was found.
    await closePools();
    await served.drop();
  });

  holdsTheSamePromises("over a real database", async () => {
    // Emptied rather than made again: a table made for each test would hide a key that
    // does not hold, because nothing would ever be written over. Emptied by the owner,
    // which is the one connection here that is not held to a customer — the service's own
    // user cannot empty a table of everybody, and that is the barrier working.
    await ask(served.admin, "delete from note");
    return notes;
  });
});
