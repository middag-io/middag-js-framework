/**
 * The same list of answers, over the network, against the real server on a free port.
 * Node.js only: there is no server to start inside the Workers runtime.
 */
import { countingIds, fixedClock, memoryLogger } from "@middag-io/framework/testing";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApp } from "../src/app.js";
import { startServer } from "../src/serve.js";
import { ASKED, AT, BINDINGS, KEY, requestOf, withoutTheId } from "./answers.js";

const log = memoryLogger();
let where = "";
let stop: () => Promise<void>;

beforeAll(() => {
  const app = createApp({ log, ids: countingIds("note"), clock: fixedClock(AT) });
  // Port 0 asks the operating system for a free one.
  const running = startServer(app, { port: 0, env: BINDINGS });
  where = `http://127.0.0.1:${running.port}`;
  stop = running.stop;
});

afterAll(async () => {
  await stop();
});

test("every answer over the network is what the list says", async () => {
  for (const asked of ASKED) {
    const answer = await fetch(requestOf(asked, where));
    expect(answer.status, asked.name).toBe(asked.status);
    expect(withoutTheId(await answer.json()), asked.name).toEqual(asked.answer);
    expect(answer.headers.get("x-request-id"), asked.name).not.toBeNull();
  }
});

test("three requests build the application once", async () => {
  // Counted where the building happens, and not where it is asked for: the store of the
  // notes is made inside `build()`, so a second build is a second store, and the note
  // the first request wrote would not be there any more. Three reads, three chances for
  // a rebuild to show itself.
  const made = await fetch(
    requestOf(
      {
        name: "create",
        method: "POST",
        path: "/v1/notes",
        key: KEY,
        body: { text: "kept across requests" },
        status: 201,
        answer: null,
      },
      where,
    ),
  );
  const { data } = (await made.json()) as { data: { id: string } };

  for (const at of [1, 2, 3]) {
    const read = await fetch(
      requestOf(
        {
          name: `read ${at}`,
          method: "GET",
          path: `/v1/notes/${data.id}`,
          key: KEY,
          status: 200,
          answer: null,
        },
        where,
      ),
    );
    expect(read.status, `read ${at}`).toBe(200);
  }
});

test("the key of the test is in no line of the log of the real server", async () => {
  const written = JSON.stringify(log.lines);
  expect(written).not.toContain(KEY);
  expect(written).not.toContain("SECRET-1");
  expect(log.lines.length).toBeGreaterThan(0);
  expect(written).toContain("note_created");
});
