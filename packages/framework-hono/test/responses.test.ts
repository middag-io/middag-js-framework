/**
 * A route may hand back what another system answered. Those answers carry a header list
 * that cannot be written, and the id of the request still has to reach the caller.
 *
 * The fixture is real. A `Response` built by hand will not do: its header list can be
 * written, and a `Headers` given to the constructor is copied into a fresh one, so sealing
 * that seals something the answer never carries. `Response.redirect` is the one fixture
 * both runtimes refuse to write; what a `fetch` answers is refused by Node.js and handed
 * over writable by the Workers runtime, so the answer with a body is proven in
 * `responses.node.test.ts`.
 */
import { expect, test } from "vitest";
import { route } from "../src/index.js";
import { harnessOf } from "./harness.js";

/** A route that answers with whatever the test builds. */
function answering(made: () => Response | Promise<Response>): ReturnType<typeof route> {
  return route({ method: "GET", path: "/v1/answer", access: "public", run: async () => made() });
}

test("the header list of the fixture cannot be written, which is what this is about", () => {
  expect(() => Response.redirect("https://elsewhere.test/", 302).headers.set("x", "y")).toThrow();
});

test("a redirect keeps its status and its place, and carries the id", async () => {
  const app = harnessOf({
    routes: [answering(() => Response.redirect("https://elsewhere.test/", 302))],
  });

  const answer = await app.fetch(new Request("https://x/v1/answer"));

  expect(answer.status).toBe(302);
  expect(answer.headers.get("location")).toBe("https://elsewhere.test/");
  expect(answer.headers.get("X-Request-Id")).toMatch(/\S/);
  expect(app.lines.filter((line) => line["event"] === "request_failed")).toEqual([]);
});

test("an answer whose headers can be written is handed on as it is, and never copied", async () => {
  const mine = new Response("mine", { status: 200, headers: { "content-type": "text/plain" } });
  const app = harnessOf({ routes: [answering(() => mine)] });

  const answer = await app.fetch(new Request("https://x/v1/answer"));

  expect(answer.status).toBe(200);
  // The id was written into the very Response the route built, so nothing was copied.
  expect(mine.headers.get("X-Request-Id")).toMatch(/\S/);
  expect(await answer.text()).toBe("mine");
});
