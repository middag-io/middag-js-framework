/** What every test of the adapter builds on: an application behind `fetch`, and no more. */
import { createApplication, createLogger } from "@middag-io/framework";
import type { Logger } from "@middag-io/framework";
import { memoryLogger } from "@middag-io/framework/testing";
import { z } from "zod";
import { createHttpApp, route } from "../src/index.js";
import type { Authenticate, Built, Reported, Route } from "../src/index.js";

export type Lines = readonly Record<string, unknown>[];

export type Harness = {
  fetch(request: Request, execution?: unknown): Promise<Response>;
  start(): Promise<Built>;
  lines: Lines;
  bindings: Record<string, unknown>;
  built: () => number;
};

/** The settings every test uses, so that a missing one is a test of its own. */
export const settings = z.object({ APP_NAME: z.string().min(1) });

export function harnessOf(
  options: {
    routes?: readonly Route[];
    authenticate?: Authenticate;
    bindings?: Record<string, unknown>;
    log?: Logger & { lines: Lines };
    build?: () => Promise<Built>;
    config?: () => Promise<never>;
    ids?: { next(): string };
    correlationHeader?: string;
    maxBodyBytes?: number;
    report?: (error: unknown, reported: Reported) => void;
    refused?: (context: unknown, route: { method: string; path: string }) => void | Promise<void>;
  } = {},
): Harness {
  const log = options.log ?? memoryLogger();
  const bindings = options.bindings ?? { APP_NAME: "the test" };
  let builds = 0;

  const app = createHttpApp<Record<string, unknown>, { APP_NAME: string }, Built>({
    log,
    ...(options.ids !== undefined ? { ids: options.ids } : {}),
    ...(options.correlationHeader !== undefined
      ? { correlationHeader: options.correlationHeader }
      : {}),
    ...(options.maxBodyBytes !== undefined ? { maxBodyBytes: options.maxBodyBytes } : {}),
    ...(options.report !== undefined ? { report: options.report } : {}),
    ...(options.refused !== undefined
      ? { refused: options.refused as (context: never, route: never) => void }
      : {}),
    config: async (given) => {
      if (options.config !== undefined) return options.config();
      const { loadConfig, fromRecord } = await import("@middag-io/framework");
      return loadConfig({ schema: settings, sources: [fromRecord("environment", given)] });
    },
    build: async () => {
      builds += 1;
      if (options.build !== undefined) return options.build();
      return {
        application: createApplication<Route>({
          modules: [{ name: "notes", routes: options.routes ?? [] }],
        }),
        ...(options.authenticate !== undefined ? { authenticate: options.authenticate } : {}),
      };
    },
  });

  return {
    fetch: (request, execution) => app.fetch(request, bindings, execution),
    start: () => app.start(bindings),
    lines: log.lines,
    bindings,
    built: () => builds,
  };
}

/** A logger that keeps its lines and hides what the real one hides. */
export function lines(): Logger & { lines: Lines } {
  return memoryLogger();
}

/** A logger that writes nowhere, for the tests that do not read the log. */
export function quiet(): Logger {
  return createLogger({ write: () => undefined });
}

export const ok = route({
  method: "GET",
  path: "/v1/ok",
  access: "public",
  run: async () => ({ status: "ok" }),
});

export async function bodyOf(answer: Response): Promise<Record<string, unknown>> {
  return (await answer.json()) as Record<string, unknown>;
}
