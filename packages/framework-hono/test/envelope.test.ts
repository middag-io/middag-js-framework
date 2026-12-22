import { expect, test } from "vitest";
import { route } from "../src/index.js";
import { bodyOf, harnessOf, ok } from "./harness.js";

test("what went well has the three fields, and nothing else", async () => {
  const app = harnessOf({ routes: [ok] });
  const answer = await app.fetch(new Request("https://x/v1/ok"));

  expect(answer.status).toBe(200);
  expect(await bodyOf(answer)).toEqual({ success: true, data: { status: "ok" }, error: null });
  expect(answer.headers.get("Cache-Control")).toBe("no-store");
});

test("what did not go well has the three fields, with the id in the error", async () => {
  const app = harnessOf({ routes: [ok] });
  const answer = await app.fetch(new Request("https://x/v1/nowhere"));

  expect(answer.status).toBe(404);
  const body = await bodyOf(answer);
  expect(body).toEqual({
    success: false,
    data: null,
    error: {
      code: "not_found",
      message: "Not found",
      requestId: answer.headers.get("X-Request-Id"),
    },
  });
});

test("the id is the same in the header, in the body and in the log", async () => {
  // Three places, one id: testing only the header would let three makers of ids through.
  const broken = route({
    method: "GET",
    path: "/v1/broken",
    access: "public",
    run: async () => {
      throw new Error("it broke");
    },
  });
  const app = harnessOf({ routes: [broken] });
  const answer = await app.fetch(new Request("https://x/v1/broken"));

  const inTheHeader = answer.headers.get("X-Request-Id");
  const inTheBody = ((await bodyOf(answer))["error"] as Record<string, unknown>)["requestId"];
  const written = app.lines.filter((line) => line["event"] === "request_failed");

  expect(inTheHeader).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  expect(inTheBody).toBe(inTheHeader);
  expect(written).toHaveLength(1);
  expect(written[0]?.["requestId"]).toBe(inTheHeader);
});

test("an id that the caller sends is ignored", async () => {
  const app = harnessOf({ routes: [ok] });
  const answer = await app.fetch(
    new Request("https://x/v1/ok", { headers: { "X-Request-Id": "from-the-caller" } }),
  );
  expect(answer.headers.get("X-Request-Id")).not.toBe("from-the-caller");
});

test("each request has an id of its own", async () => {
  const app = harnessOf({ routes: [ok] });
  const first = await app.fetch(new Request("https://x/v1/ok"));
  const second = await app.fetch(new Request("https://x/v1/ok"));
  expect(first.headers.get("X-Request-Id")).not.toBe(second.headers.get("X-Request-Id"));
});

test("the id comes from ids when there is one", async () => {
  const { countingIds } = await import("@middag-io/framework/testing");
  const app = harnessOf({ routes: [ok], ids: countingIds("req") });
  expect((await app.fetch(new Request("https://x/v1/ok"))).headers.get("X-Request-Id")).toBe(
    "req-1",
  );
  expect((await app.fetch(new Request("https://x/v1/ok"))).headers.get("X-Request-Id")).toBe(
    "req-2",
  );
});
