/**
 * The notes of the example, over a real database.
 *
 * The domain does not change and neither does its interface: what is proved here is that
 * the same `Notes` answers the same things with a database underneath. The rules above it
 * are tested in `domain.test.ts` and know nothing about any of this.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { verdictOn, whyItFailed } from "../../../packages/framework-sql/test/support/needs.js";
import { freshDatabase } from "../../../packages/framework-sql/test/support/postgres.js";
import { closePools, openPostgres } from "../../../packages/framework-sql/src/postgres.js";
import type { Notes } from "../src/domain/notes.js";
import { memoryNotes } from "../src/data/memory.js";
import { databaseNotes } from "../src/data/notes.js";
import type { Tables } from "../src/data/notes.js";
import { asOneUser } from "../../../packages/framework-sql/test/support/users.js";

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
  let own: Awaited<ReturnType<typeof freshDatabase>>;
  let notes: Notes;

  beforeAll(async () => {
    own = await freshDatabase();
    const { database } = await openPostgres<Tables>({ ...asOneUser(own.url), timeoutMs: 5_000 });
    // The migration of the example, applied once, as a deploy applies it.
    await database.run(asRaw(readFileSync("examples/service/migrations/0001_note.sql", "utf8")));
    // The example reads the package by its name, so its `Statement` is the one in `dist`;
    // this test reaches into `src` for `openPostgres`, which is not exported yet, so its
    // `Statement` is the one there. The two are branded by a `unique symbol` that is not
    // exported, so they are different types on purpose — which is what stops a step of one
    // client being passed to another. The cast is that seam and nothing else, and it goes
    // when middag-io/middag-js-framework#18 exports `openPostgres` and the test can read
    // the package by its name like the example does.
    notes = databaseNotes(database as unknown as Parameters<typeof databaseNotes>[0]);
  });

  afterAll(async () => {
    // The pool is kept by address for the whole process, so it outlives this file unless
    // it is closed. Dropping the database underneath an open pool ends its connections
    // from the other side, and `pg` then reports `Connection terminated unexpectedly`
    // with no test to attach it to — which is how this was found.
    await closePools();
    await own.drop();
  });

  holdsTheSamePromises("over a real database", async () => {
    // Emptied rather than made again: a table made for each test would hide a key that
    // does not hold, because nothing would ever be written over.
    await emptyIt();
    return notes;
  });

  async function emptyIt(): Promise<void> {
    const { database } = await openPostgres<Tables>({ ...asOneUser(own.url), timeoutMs: 5_000 });
    await database.run(asRaw("delete from note"));
  }
});

/** A statement of our own, which `run` sends as it sends any other. */
function asRaw(sql: string): never {
  return { compile: () => ({ sql, parameters: [], query: { kind: "RawNode" } }) } as never;
}
