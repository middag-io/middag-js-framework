/**
 * The same copy, over an answer that carries a body.
 *
 * Only in Node.js: measured on both, a `fetch` of a `data:` address answers a header list
 * that Node.js refuses to write and that the Workers runtime hands over writable, so this
 * is where the body of a copied answer can be proven. `responses.test.ts` proves the
 * refusal itself in both runtimes, with a redirect, which carries no body.
 */
import { expect, test } from "vitest";
import { route } from "../src/index.js";
import { harnessOf } from "./harness.js";

/** An answer of another system, with a body, and no server to run. */
function fromElsewhere(): Promise<Response> {
  return fetch("data:text/plain;charset=utf-8,what%20the%20other%20system%20said");
}

test("what a fetch answers cannot be written here, which is what this is about", async () => {
  const fetched = await fromElsewhere();
  expect(() => fetched.headers.set("x", "y")).toThrow();
});

test("an answer of another system keeps its status, its headers and its body", async () => {
  const app = harnessOf({
    routes: [
      route({ method: "GET", path: "/v1/answer", access: "public", run: () => fromElsewhere() }),
    ],
  });

  const answer = await app.fetch(new Request("https://x/v1/answer"));

  expect(answer.status).toBe(200);
  expect(answer.headers.get("content-type")).toContain("text/plain");
  expect(answer.headers.get("X-Request-Id")).toMatch(/\S/);
  expect(await answer.text()).toBe("what the other system said");
  expect(app.lines.filter((line) => line["event"] === "request_failed")).toEqual([]);
});
