/** The list of answers, in the Workers runtime, through `fetch`. */
import { countingIds, fixedClock, memoryLogger } from "@middag-io/framework/testing";
import { expect, test } from "vitest";
import { createApp } from "../src/app.js";
import { ASKED, AT, BINDINGS, KEY, requestOf, withoutTheId } from "./answers.js";

function serviceOf(): { app: ReturnType<typeof createApp>; log: ReturnType<typeof memoryLogger> } {
  const log = memoryLogger();
  return {
    log,
    app: createApp({ log, ids: countingIds("note"), clock: fixedClock(AT) }),
  };
}

test("every answer is what the list says", async () => {
  const { app } = serviceOf();
  for (const asked of ASKED) {
    const answer = await app.fetch(requestOf(asked, "https://notes.example"), BINDINGS);
    expect(answer.status, asked.name).toBe(asked.status);
    expect(withoutTheId(await answer.json()), asked.name).toEqual(asked.answer);
    expect(answer.headers.get("X-Request-Id"), asked.name).not.toBeNull();
  }
});

test("the activity module writes a line for the note, without importing the notes", async () => {
  const { app, log } = serviceOf();
  await app.fetch(
    requestOf(
      {
        name: "create",
        method: "POST",
        path: "/v1/notes",
        key: KEY,
        body: { text: "hello" },
        status: 201,
        answer: null,
      },
      "https://notes.example",
    ),
    BINDINGS,
  );
  const said = log.lines.filter((line) => line["event"] === "note_created");
  expect(said).toHaveLength(1);
  expect(said[0]).toMatchObject({ noteId: "note-1", customerRef: "c1" });
});

test("the key of the test is in no line of the log", async () => {
  const { app, log } = serviceOf();
  for (const asked of ASKED) {
    await app.fetch(requestOf(asked, "https://notes.example"), BINDINGS);
  }
  const written = JSON.stringify(log.lines);

  expect(written).not.toContain(KEY);
  expect(written).not.toContain("SECRET-1");
  // The control: the log is not empty, and it does carry what nobody hides.
  expect(log.lines.length).toBeGreaterThan(0);
  expect(written).toContain("note_created");
});
