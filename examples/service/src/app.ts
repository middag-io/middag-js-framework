import { Hono } from "hono";
import { VERSION as ADAPTER_VERSION } from "@middag-io/framework-hono";
import { greeting } from "./domain/greeting.js";

/**
 * The service of middag-io/middag-js-framework#9 is built here. Until then it only
 * proves that the workspaces, the direction of the imports and the two runtimes work.
 */
export function createApp(): Hono {
  const app = new Hono();
  app.get("/about", (c) => c.json({ greeting: greeting(), adapter: ADAPTER_VERSION }));
  return app;
}
