import { createApplication } from "@middag-io/framework";
import { expect, test } from "vitest";
import { createHttpApp, route } from "../src/index.js";
import type { Route } from "../src/index.js";
import { quiet, settings } from "./harness.js";

test("a route without access does not compile", () => {
  // @ts-expect-error -- `access` says who may enter, and a route has to say it.
  const made = route({
    method: "GET",
    path: "/v1/no-access",
    run: async () => null,
  });
  expect(made).toBeDefined();
});

test("an object that route() did not make is not a route", () => {
  const byHand = { method: "GET", path: "/v1/by-hand", access: "public" } as const;
  const application = createApplication<Route>({
    // @ts-expect-error -- only `route()` makes a route; an object of the same shape is not one.
    modules: [{ name: "notes", routes: [byHand] }],
  });
  expect(application.routes).toHaveLength(1);
});

test("what build returned keeps its type in start", async () => {
  const app = createHttpApp<
    Record<string, unknown>,
    { APP_NAME: string },
    {
      application: ReturnType<typeof createApplication<Route>>;
      invoices: { count: number };
    }
  >({
    log: quiet(),
    config: async (bindings) => {
      const { fromRecord, loadConfig } = await import("@middag-io/framework");
      return loadConfig({ schema: settings, sources: [fromRecord("environment", bindings)] });
    },
    build: async () => ({
      application: createApplication<Route>({ modules: [{ name: "notes" }] }),
      invoices: { count: 7 },
    }),
  });

  const started = await app.start({ APP_NAME: "the test" });
  // Typed, and not `unknown`: the number below would not compile otherwise.
  const count: number = started.invoices.count;
  expect(count).toBe(7);
});
