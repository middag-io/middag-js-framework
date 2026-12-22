// What somebody who never saw this repository gets: the two packages from npm, in an
// empty folder, and the example of the README of `framework-hono` answering `/health`.
// It is run by the `installs` job of .github/workflows/publish.yml, after a publish.
import {
  createApplication,
  createLogger,
  fromRecord,
  isSecret,
  loadConfig,
} from "@middag-io/framework";
import { createHttpApp, reply, route } from "@middag-io/framework-hono";
import { z } from "zod";

const settings = z.object({ APP_NAME: z.string().min(1), API_KEY: z.custom(isSecret) });

const createNote = route({
  method: "POST",
  path: "/v1/notes",
  access: "authenticated",
  body: z.strictObject({ text: z.string().min(1).max(500) }),
  run: async ({ body }) => reply(201, { text: body.text }),
});

const app = createHttpApp({
  log: createLogger(),
  config: (bindings) =>
    loadConfig({
      schema: settings,
      sources: [fromRecord("environment", bindings)],
      secrets: ["API_KEY"],
    }),
  build: async () => ({
    application: createApplication({ modules: [{ name: "notes", routes: [createNote] }] }),
  }),
});

const bindings = { APP_NAME: "installed from npm", API_KEY: "a-key" };
const answer = await app.fetch(new Request("https://x/health"), bindings);
const body = await answer.json();

const said = JSON.stringify(body);
if (answer.status !== 200 || body?.data?.status !== "ok") {
  process.stderr.write(`/health answered ${answer.status} ${said}\n`);
  process.exit(1);
}
if (answer.headers.get("x-request-id") === null) {
  process.stderr.write("the answer carries no request id\n");
  process.exit(1);
}
process.stdout.write(`the packages installed from npm answer /health: ${said}\n`);
