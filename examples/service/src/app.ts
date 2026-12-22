/**
 * The service. It is a function and not an application, so that a test gives its own log,
 * its own ids and its own clock, and `worker.ts` and `server.ts` only call it.
 */
import {
  AppError,
  createApplication,
  fromRecord,
  isSecret,
  loadConfig,
} from "@middag-io/framework";
import type { Clock, Ids, Logger, Module, Secret } from "@middag-io/framework";
import { createHttpApp, route } from "@middag-io/framework-hono";
import type { Authenticate, Built, Identity, Route } from "@middag-io/framework-hono";
import { z } from "zod";
import { memoryNotes } from "./data/memory.js";
import { activityModule } from "./modules/activity.js";
import { notesModule } from "./modules/notes.js";

const settings = z.object({
  APP_NAME: z.string().min(1),
  API_KEYS: z.custom<Secret>(isSecret, { message: "API_KEYS is a secret" }),
});

const keys = z.array(
  z.strictObject({ key: z.string().min(1), actor: z.string().min(1), customer: z.string().min(1) }),
);

/** One key of the example. Only the example: a real service does not keep keys like this. */
type Key = { key: string; actor: string; customer: string };

function keysOf(secret: Secret): Key[] {
  let read: unknown;
  try {
    read = JSON.parse(secret.reveal());
  } catch {
    throw new AppError({
      kind: "not_configured",
      code: "api_keys_invalid",
      message: "Service not configured",
    });
  }
  const checked = keys.safeParse(read);
  if (!checked.success) {
    throw new AppError({
      kind: "not_configured",
      code: "api_keys_invalid",
      message: "Service not configured",
    });
  }
  return checked.data;
}

/** The SHA-256 of a text, so that two keys of different lengths are compared alike. */
async function digestOf(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

/**
 * Whether two keys are the same, compared by their SHA-256 so that two of different
 * lengths take the same path, and byte by byte to the end so that the time it takes says
 * nothing about how much of the key was right.
 *
 * The time it takes is not something a test can see. What a test can hold is the answer,
 * and that is what `app.test.ts` does, with a prefix and a longer key among the cases.
 */
export async function sameKey(sent: string, known: string): Promise<boolean> {
  const [one, other] = await Promise.all([digestOf(sent), digestOf(known)]);
  return sameBytes(one, other);
}

/** Compares two digests whole, and never stops at the first byte that differs. */
function sameBytes(one: Uint8Array, other: Uint8Array): boolean {
  let different = one.length ^ other.length;
  for (let at = 0; at < one.length; at += 1) {
    different |= (one[at] ?? 0) ^ (other[at % other.length] ?? 0);
  }
  return different === 0;
}

function authenticateWith(given: readonly Key[]): Authenticate {
  return async (request) => {
    const sent = request.headers.get("authorization") ?? "";
    const [kind, value] = sent.split(" ");
    if (kind?.toLowerCase() !== "bearer" || value === undefined) return null;

    let found: Identity | null = null;
    // Every key is looked at, so the answer does not say which one nearly matched.
    for (const one of given) {
      if (await sameKey(value, one.key)) {
        found = {
          actor: { type: "person", id: one.actor },
          customerRef: one.customer,
          origin: "api",
        };
      }
    }
    return found;
  };
}

export type Service = Built & { appName: string };

/**
 * `ids` names what the service keeps, such as a note. The request id is of the adapter,
 * which makes its own: tying the two would make the id of a note depend on how many
 * requests came before it, and two runtimes would stop agreeing for no reason.
 */
export function createApp(options: { log: Logger; ids: Ids; clock: Clock }): {
  start(bindings: Record<string, unknown>): Promise<Service>;
  fetch(
    request: Request,
    bindings: Record<string, unknown>,
    execution?: unknown,
  ): Promise<Response>;
} {
  return createHttpApp<Record<string, unknown>, z.infer<typeof settings>, Service>({
    log: options.log,
    config: (bindings) =>
      loadConfig({
        schema: settings,
        sources: [fromRecord("environment", bindings)],
        secrets: ["API_KEYS"],
      }),
    build: async (config) => ({
      appName: config.APP_NAME,
      application: createApplication<Route>({
        modules: [
          notesModule({ notes: memoryNotes(), clock: options.clock, ids: options.ids }),
          activityModule(),
          aboutModule(config.APP_NAME),
        ],
      }),
      authenticate: authenticateWith(keysOf(config.API_KEYS)),
    }),
  });
}

/** The one open route: it says the name of the service and nothing of anybody. */
function aboutModule(appName: string): Module<Route> {
  return {
    name: "about",
    routes: [
      route({
        method: "GET",
        path: "/v1/about",
        access: "public",
        run: async () => ({ name: appName }),
      }),
    ],
  };
}
