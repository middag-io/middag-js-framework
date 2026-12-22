/** The service on Workers. It calls `createApp` once, when this file loads. */
import { createLogger } from "@middag-io/framework";
import { createApp } from "./app.js";

const app = createApp({
  log: createLogger({ time: false }),
  ids: { next: () => crypto.randomUUID() },
  clock: { now: () => new Date() },
});

export default { fetch: app.fetch };
