/** The service on Node.js. It calls `createApp` once, and then starts a server. */
import { createLogger } from "@middag-io/framework";
import { createApp } from "./app.js";
import { startServer } from "./serve.js";

const app = createApp({
  log: createLogger({ time: true }),
  ids: { next: () => crypto.randomUUID() },
  clock: { now: () => new Date() },
});

const running = startServer(app, {
  port: Number(process.env["PORT"] ?? 8080),
  env: process.env as Record<string, unknown>,
});

// Stops taking new requests, and waits for the ones that are open.
process.on("SIGTERM", () => {
  void running.stop().then(() => process.exit(0));
});
