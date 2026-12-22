// The example of the README of this package, as it is written there. If it stops
// compiling or stops answering, this test says so before a reader finds out.
import {
  AppError,
  createApplication,
  createLogger,
  fromRecord,
  isSecret,
  loadConfig,
} from "@middag-io/framework";
import type { Secret } from "@middag-io/framework";
import { expect, test } from "vitest";
import { z } from "zod";
import { createHttpApp, reply, route } from "../src/index.js";
import type { Route } from "../src/index.js";

const settings = z.object({ APP_NAME: z.string().min(1), API_KEY: z.custom<Secret>(isSecret) });

const createNote = route({
  method: "POST",
  path: "/v1/notes",
  access: "authenticated",
  body: z.strictObject({ text: z.string().min(1).max(500) }),
  run: async ({ body }, context) => {
    if (!context.actor) {
      throw new AppError({ kind: "internal", code: "no_actor", message: "No actor" });
    }
    return reply(201, { text: body.text, by: context.actor.id });
  },
});

const app = createHttpApp({
  log: createLogger({ write: () => undefined }),
  config: (bindings: Record<string, unknown>) =>
    loadConfig({
      schema: settings,
      sources: [fromRecord("environment", bindings)],
      secrets: ["API_KEY"],
    }),
  build: async () => ({
    application: createApplication<Route>({
      modules: [{ name: "notes", routes: [createNote] }],
    }),
    authenticate: async () => ({
      actor: { type: "person" as const, id: "ana" },
      customerRef: null,
      origin: "api" as const,
    }),
  }),
});

test("the example of the README answers", async () => {
  const answer = await app.fetch(
    new Request("https://x/v1/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "hello" }),
    }),
    { APP_NAME: "notes", API_KEY: "a-key" },
  );

  expect(answer.status).toBe(201);
  expect(await answer.json()).toEqual({
    success: true,
    data: { text: "hello", by: "ana" },
    error: null,
  });
});
