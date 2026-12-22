import { AppError } from "@middag-io/framework";
import type { ErrorKind } from "@middag-io/framework";
import { expect, test } from "vitest";
import { route } from "../src/index.js";
import { bodyOf, harnessOf } from "./harness.js";

/** A route that throws whatever the test hands it. */
function throwing(error: unknown): ReturnType<typeof route> {
  return route({
    method: "GET",
    path: "/v1/throws",
    access: "public",
    run: async () => {
      throw error;
    },
  });
}

const KINDS: readonly [ErrorKind, number][] = [
  ["invalid", 400],
  ["unauthenticated", 401],
  ["forbidden", 403],
  ["not_found", 404],
  ["conflict", 409],
  ["rate_limited", 429],
  ["unsupported", 501],
  ["not_configured", 503],
  ["dependency_failed", 502],
  ["outcome_unknown", 504],
  ["partly_done", 500],
  ["unavailable", 503],
  ["internal", 500],
];

test("each kind of error has its status, and the error says its own code", async () => {
  expect(KINDS).toHaveLength(13);
  for (const [kind, status] of KINDS) {
    const app = harnessOf({
      routes: [throwing(new AppError({ kind, code: `a_${kind}`, message: `Message of ${kind}` }))],
    });
    const answer = await app.fetch(new Request("https://x/v1/throws"));
    expect(answer.status, kind).toBe(status);
    expect((await bodyOf(answer))["error"]).toMatchObject({
      code: `a_${kind}`,
      message: `Message of ${kind}`,
    });
  }
});

test("an error that is not ours says nothing of itself", async () => {
  // The message of an error nobody foresaw is the easiest way for a value to reach the
  // caller, and it is the one this has to stop.
  const app = harnessOf({ routes: [throwing(new Error("the token SECRET-1 did not work"))] });
  const answer = await app.fetch(new Request("https://x/v1/throws"));

  expect(answer.status).toBe(500);
  const written = JSON.stringify(await bodyOf(answer));
  expect(written).not.toContain("SECRET-1");
  expect(written).not.toContain("did not work");
  expect(JSON.parse(written)["error"]).toMatchObject({
    code: "internal_error",
    message: "Internal error",
  });
});

test("what is thrown and is not even an error says nothing either", async () => {
  for (const thrown of ["SECRET-1", { body: "SECRET-1" }, null, 7]) {
    const app = harnessOf({ routes: [throwing(thrown)] });
    const answer = await app.fetch(new Request("https://x/v1/throws"));
    expect(answer.status).toBe(500);
    expect(JSON.stringify(await bodyOf(answer))).not.toContain("SECRET-1");
  }
});

test("the fields of an error reach the answer, and retryAfterSeconds becomes a header", async () => {
  const app = harnessOf({
    routes: [
      throwing(
        new AppError({
          kind: "rate_limited",
          code: "too_many",
          message: "Too many",
          fields: ["contact.email"],
          retryAfterSeconds: 30,
        }),
      ),
    ],
  });
  const answer = await app.fetch(new Request("https://x/v1/throws"));
  expect(answer.status).toBe(429);
  expect(answer.headers.get("Retry-After")).toBe("30");
  expect((await bodyOf(answer))["error"]).toMatchObject({ fields: ["contact.email"] });
});

test("an error is told once: error from 500 up, warn below, and nothing for a 404", async () => {
  const heavy = harnessOf({ routes: [throwing(new Error("broke"))] });
  await heavy.fetch(new Request("https://x/v1/throws"));
  const told = heavy.lines.filter((line) => line["event"] === "request_failed");
  expect(told).toHaveLength(1);
  expect(told[0]?.["level"]).toBe("error");

  const light = harnessOf({
    routes: [throwing(new AppError({ kind: "conflict", code: "taken", message: "Taken" }))],
  });
  await light.fetch(new Request("https://x/v1/throws"));
  expect(light.lines.filter((line) => line["event"] === "request_failed")[0]?.["level"]).toBe(
    "warn",
  );

  const missing = harnessOf({ routes: [] });
  await missing.fetch(new Request("https://x/v1/nowhere"));
  expect(missing.lines.filter((line) => line["event"] === "request_failed")).toEqual([]);
});

test("report is called from 500 up and never below, and a report that throws is told", async () => {
  const seen: string[] = [];
  const heavy = harnessOf({
    routes: [throwing(new Error("broke"))],
    report: (error) => seen.push(String((error as Error).message)),
  });
  await heavy.fetch(new Request("https://x/v1/throws"));
  expect(seen).toEqual(["broke"]);

  const light = harnessOf({
    routes: [throwing(new AppError({ kind: "not_found", code: "gone", message: "Gone" }))],
    report: () => seen.push("should not happen"),
  });
  await light.fetch(new Request("https://x/v1/throws"));
  expect(seen).toEqual(["broke"]);

  const angry = harnessOf({
    routes: [throwing(new Error("broke"))],
    report: () => {
      throw new Error("the report broke too");
    },
  });
  const answer = await angry.fetch(new Request("https://x/v1/throws"));
  expect(answer.status).toBe(500);
  expect((await bodyOf(answer))["error"]).toMatchObject({ code: "internal_error" });
  expect(angry.lines.some((line) => line["event"] === "report_failed")).toBe(true);
});

test("a kind the package did not have yet is a 500", async () => {
  const odd = new AppError({ kind: "internal", code: "from_the_future", message: "Later" });
  Object.defineProperty(odd, "kind", { value: "a_kind_of_a_minor" });
  const app = harnessOf({ routes: [throwing(odd)] });
  expect((await app.fetch(new Request("https://x/v1/throws"))).status).toBe(500);
});
