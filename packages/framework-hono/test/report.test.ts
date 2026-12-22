/** Whoever is told about a failure is told which phase it happened in, and never guesses. */
import { AppError } from "@middag-io/framework";
import type { Context } from "@middag-io/framework";
import { expect, test } from "vitest";
import { route } from "../src/index.js";
import type { Reported } from "../src/index.js";
import { harnessOf, ok } from "./harness.js";

/** What a report keeps, so a test can read the phase and whether a context came with it. */
function keeping(): {
  seen: { phase: string; context: Context | null }[];
  report: (error: unknown, reported: Reported) => void;
} {
  const seen: { phase: string; context: Context | null }[] = [];
  return {
    seen,
    report: (_error, reported) => seen.push({ phase: reported.phase, context: reported.context }),
  };
}

test("a configuration that never loaded is reported, in the phase config", async () => {
  const { seen, report } = keeping();
  const app = harnessOf({
    report,
    config: async () => {
      throw new AppError({ kind: "not_configured", code: "config_invalid", message: "No" });
    },
  });

  const answer = await app.fetch(new Request("https://x/v1/ok"));

  expect(answer.status).toBe(503);
  expect(seen).toEqual([{ phase: "config", context: null }]);
});

test("a build that threw is reported, in the phase start", async () => {
  const { seen, report } = keeping();
  const app = harnessOf({
    report,
    build: async () => {
      throw new Error("the database is not there");
    },
  });

  const answer = await app.fetch(new Request("https://x/v1/ok"));

  expect(answer.status).toBe(503);
  expect(seen).toEqual([{ phase: "start", context: null }]);
});

test("a route that failed is reported, in the phase request, with its context", async () => {
  const { seen, report } = keeping();
  const boom = route({
    method: "GET",
    path: "/v1/boom",
    access: "public",
    run: async () => {
      throw new Error("broke");
    },
  });
  const app = harnessOf({ routes: [boom], report });

  const answer = await app.fetch(new Request("https://x/v1/boom"));

  expect(answer.status).toBe(500);
  expect(seen).toHaveLength(1);
  expect(seen[0]?.phase).toBe("request");
  expect(seen[0]?.context).not.toBeNull();
  expect(seen[0]?.context?.requestId).toBe(answer.headers.get("X-Request-Id"));
});

test("the error given to the report is the one that was thrown, in every phase", async () => {
  const errors: unknown[] = [];
  const report = (error: unknown): void => void errors.push(error);
  const own = new AppError({ kind: "not_configured", code: "config_invalid", message: "No" });
  const other = new Error("the database is not there");

  await harnessOf({
    report,
    config: async () => {
      throw own;
    },
  }).fetch(new Request("https://x/v1/ok"));
  await harnessOf({
    report,
    build: async () => {
      throw other;
    },
  }).fetch(new Request("https://x/v1/ok"));

  expect(errors).toEqual([own, other]);
});

test("a report that throws in a phase with no context is told, and the answer does not change", async () => {
  const app = harnessOf({
    report: () => {
      throw new Error("the report broke too");
    },
    build: async () => {
      throw new Error("the database is not there");
    },
  });

  const answer = await app.fetch(new Request("https://x/v1/ok"));

  expect(answer.status).toBe(503);
  expect(app.lines.some((line) => line["event"] === "report_failed")).toBe(true);
});

test("a service that is well is reported about nothing", async () => {
  const { seen, report } = keeping();
  const app = harnessOf({ routes: [ok], report });

  expect((await app.fetch(new Request("https://x/v1/ok"))).status).toBe(200);
  expect(seen).toEqual([]);
});
