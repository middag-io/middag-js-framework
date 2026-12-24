// What somebody who never saw this repository gets: the packages from npm, in an empty
// folder, the example of the README of `framework-hono` answering `/health`, and the
// program of `framework-sql` copying the migrations it publishes.
// It is run by the `installs` job of .github/workflows/publish.yml, after a publish.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createApplication,
  createLogger,
  fromRecord,
  isSecret,
  loadConfig,
} from "@middag-io/framework";
import { createHttpApp, reply, route } from "@middag-io/framework-hono";
import { sql } from "@middag-io/framework-sql";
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

// `framework-sql` is a library and a program, and the program reads the migrations of
// the framework from its own folder once installed. `add-d1` copies them into an empty
// folder, which is the one command that needs neither a database nor a credential: a
// tarball published without `migrations/` copies nothing here and says so.
if (typeof sql !== "function") {
  process.stderr.write("@middag-io/framework-sql does not export `sql`\n");
  process.exit(1);
}

const into = mkdtempSync(join(tmpdir(), "d1-"));
// The program by its path under `node_modules`, and never `npx`, which would reach a
// registry when the install left no binary behind — and then the test would pass on a
// package it downloaded instead of the one that was just installed.
const program = join("node_modules", ".bin", "framework-sql");
const copied = spawnSync(program, ["add-d1", "--dir", into], { encoding: "utf8" });
if (copied.status !== 0) {
  process.stderr.write(`framework-sql add-d1 left with ${copied.status}: ${copied.stderr}`);
  process.exit(1);
}
const migrations = readdirSync(into).filter((name) => name.endsWith(".sql"));
if (migrations.length === 0) {
  process.stderr.write("the package published no migration to copy\n");
  process.exit(1);
}
process.stdout.write(`the program copied its migrations: ${migrations.join(", ")}\n`);

// The README of `framework-sql` tells whoever owns the database to run this file once,
// by this path, before the first migration. A package that does not carry it sends them
// to a file that is not there.
const usersSql = join("node_modules", "@middag-io", "framework-sql", "users.sql");
if (!existsSync(usersSql)) {
  process.stderr.write(`the package published no ${usersSql}, which its README says to run\n`);
  process.exit(1);
}
process.stdout.write("the file the README says to run is in the package: users.sql\n");
