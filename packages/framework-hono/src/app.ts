/**
 * The application behind HTTP. This is the only place that knows a status, and the same
 * `fetch` answers in Workers and in Node.js.
 */
import { AppError, createContext, endContext, isAppError } from "@middag-io/framework";
import type {
  Actor,
  Application,
  Context,
  Ids,
  LoadedConfig,
  Logger,
  Origin,
} from "@middag-io/framework";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { Hono } from "hono";
import type { Context as HonoContext } from "hono";
import { answered, refusedWith, statusOf, withStatus } from "./envelope.js";
import { made, repliedOf } from "./route.js";
import type { Input, Made, Method, Route } from "./route.js";

/** A correlation that a caller sends has to survive a header and a log line. */
const CORRELATION = /^[A-Za-z0-9_-]{1,64}$/;

/** One mebibyte, when nobody says otherwise. */
const MAX_BODY = 1024 * 1024;

/** The one address the adapter keeps for itself. */
const HEALTH = "/health";

/** Who is asking, as the application knows it. */
export interface Identity {
  actor: Actor;
  realActor?: Actor;
  customerRef: string | null;
  /** `web` for a session, `api` for a key. */
  origin: "web" | "api";
}

/**
 * Where a failure happened, for whoever is told about it.
 *
 * The phase says it, and nothing has to be guessed from what is missing: a service that
 * never read its settings, one whose `build()` threw, and a route that failed are three
 * different pages of a runbook. A MINOR of the package may add a phase, so a `switch` over
 * one needs a default case.
 *
 * There is a context only once the request has one. `config` and `start` happen before any
 * request, and a request that failed while finding out who was asking has none either.
 */
export interface Reported {
  phase: "config" | "start" | "request";
  context: Context | null;
}

/** How a project says who is asking. It may need the same database as the modules. */
export type Authenticate = (request: Request, signal: AbortSignal) => Promise<Identity | null>;

/** What `build()` has to answer. An application adds whatever else it needs. */
export interface Built {
  application: Application<Route>;
  authenticate?: Authenticate;
}

/** What one request carries while it is answered. */
type State = {
  requestId: string;
  correlationId: string;
  log: Logger;
  report: ((error: unknown, reported: Reported) => void) | undefined;
  refused:
    | ((context: Context, route: { method: Method; path: string }) => void | Promise<void>)
    | undefined;
  maxBodyBytes: number;
  execution: unknown;
  built: Built;
  /** The context of this request, once a route has one. */
  context: Context | null;
  /** What the request handed to the platform, and the end waits for. */
  waiting: Promise<unknown>[];
};

/** The state of the request being answered, read by the handlers of Hono. */
const states = new WeakMap<Request, State>();

/** A signal that never aborts, for a write that may not be cut in the middle. */
function neverStops(): AbortSignal {
  return new AbortController().signal;
}

function hasWaitUntil(
  execution: unknown,
): execution is { waitUntil(promise: Promise<unknown>): void } {
  return (
    typeof execution === "object" &&
    execution !== null &&
    typeof (execution as { waitUntil?: unknown }).waitUntil === "function"
  );
}

/** Puts a promise where the platform will wait for it, when there is one. */
function alsoWaitFor(execution: unknown, promise: Promise<unknown>): void {
  if (hasWaitUntil(execution)) execution.waitUntil(promise);
}

/** The paths of what the schema refused, and never a value nor what the library said. */
function pathsOf(issues: readonly StandardSchemaV1.Issue[]): string[] {
  const paths: string[] = [];
  for (const issue of issues) {
    const path = issue.path;
    if (path === undefined || path.length === 0) continue;
    paths.push(path.map((one) => String(typeof one === "object" ? one.key : one)).join("."));
  }
  return [...new Set(paths)].sort();
}

/** Reads one part of the input through its schema. */
async function checked(schema: StandardSchemaV1 | undefined, value: unknown): Promise<unknown> {
  if (schema === undefined) return undefined;
  const answer = await schema["~standard"].validate(value);
  if (answer.issues !== undefined) {
    const fields = pathsOf(answer.issues);
    throw new AppError({
      kind: "invalid",
      code: "validation_error",
      message: "The input is not valid",
      ...(fields.length > 0 ? { fields } : {}),
    });
  }
  return answer.value;
}

/** The bytes of the body, counted while they are read and never from a header. */
async function bytesOf(request: Request, max: number): Promise<Uint8Array> {
  const body = request.body;
  if (body === null) return new Uint8Array();
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw withStatus(
        new AppError({
          kind: "invalid",
          code: "body_too_large",
          message: "The body is too large",
        }),
        413,
      );
    }
    parts.push(value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}

/** A query where a key that came twice is a list. */
function queryOf(c: HonoContext): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};
  const asked = new URL(c.req.url).searchParams;
  for (const name of new Set(asked.keys())) {
    const values = asked.getAll(name);
    // One value is the value, and `join` says it without a branch nothing can reach.
    query[name] = values.length > 1 ? values : values.join("");
  }
  return query;
}

/** The answer to an error, by its kind, with nothing of an error that is not ours. */
function answerTo(
  error: unknown,
  state: State,
): { status: number; body: unknown; retryAfter?: number } {
  if (!isAppError(error)) {
    return {
      status: 500,
      body: refusedWith({
        code: "internal_error",
        message: "Internal error",
        requestId: state.requestId,
      }),
    };
  }
  const told = error as AppError;
  const said = refusedWith({
    code: told.code,
    message: told.message,
    requestId: state.requestId,
    ...(told.fields !== undefined ? { fields: told.fields } : {}),
  });
  const answer: { status: number; body: unknown; retryAfter?: number } = {
    status: statusOf(told),
    body: said,
  };
  if (told.retryAfterSeconds !== undefined) answer.retryAfter = told.retryAfterSeconds;
  return answer;
}

/** An error is told once: `error` from 500 up, `warn` below, and nothing for a 404. */
function tellOf(state: State, status: number, error: unknown, context: Context | null): void {
  if (status === 404) return;
  const log = context?.log ?? state.log;
  log.log(status >= 500 ? "error" : "warn", "request_failed", { status, error });
  if (status < 500) return;
  reportTo(state.report, log, error, { phase: "request", context });
}

/**
 * Hands the error to whoever reports them. It never changes the answer, and a reporter
 * that throws is written down and nothing more.
 */
function reportTo(
  report: ((error: unknown, reported: Reported) => void) | undefined,
  log: Logger,
  error: unknown,
  reported: Reported,
): void {
  if (report === undefined) return;
  try {
    report(error, reported);
  } catch (failed) {
    log.log("error", "report_failed", { error: failed });
  }
}

export function createHttpApp<Bindings extends object, Config, App extends Built>(options: {
  config(bindings: Bindings): Promise<LoadedConfig<Config>>;
  build(config: Config, bindings: Bindings): Promise<App>;
  report?(error: unknown, reported: Reported): void;
  log: Logger;
  ids?: Ids;
  /** Read only when it is named here; ignored by default. */
  correlationHeader?: string;
  /** 1 MiB by default. */
  maxBodyBytes?: number;
  /** Called when the access of a route answered `false` to somebody already identified. */
  refused?(context: Context, route: { method: Method; path: string }): void | Promise<void>;
}): {
  start(bindings: Bindings): Promise<App>;
  fetch(request: Request, bindings: Bindings, execution?: unknown): Promise<Response>;
} {
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY;
  const configs = new WeakMap<Bindings, Promise<LoadedConfig<Config>>>();
  const readies = new WeakMap<Bindings, Promise<{ app: App; hono: Hono }>>();

  /** Kept while it works; a failure is forgotten, so the next request tries again. */
  function once<T>(
    kept: WeakMap<Bindings, Promise<T>>,
    bindings: Bindings,
    make: () => Promise<T>,
  ): Promise<T> {
    const already = kept.get(bindings);
    if (already !== undefined) return already;
    const making = make();
    kept.set(bindings, making);
    // The catch of a rejection runs before any later request is served, so there is
    // nothing newer here to protect.
    making.catch(() => kept.delete(bindings));
    return making;
  }

  function readyOf(bindings: Bindings): Promise<{ app: App; hono: Hono }> {
    return once(readies, bindings, async () => {
      const config = await once(configs, bindings, () => options.config(bindings));
      const app = await options.build(config.values, bindings);
      return { app, hono: honoOf(app) };
    });
  }

  function honoOf(app: App): Hono {
    const routes = app.application.routes.map(made);
    refuseWrongRoutes(routes);
    const hono = new Hono();
    for (const one of routes) {
      hono.on(one.method, one.path, (c: HonoContext) => answerFor(one, c));
    }
    hono.all("*", (c: HonoContext) => {
      const state = stateOf(c);
      return c.json(
        refusedWith({ code: "not_found", message: "Not found", requestId: state.requestId }),
        404,
      );
    });
    return hono;
  }

  function stateOf(c: HonoContext): State {
    // Put there before Hono is asked to answer, and read only from inside an answer. A
    // branch for the other case would be one nothing can reach.
    return states.get(c.req.raw) as State;
  }

  /** The access, and then the input, in that order, so nobody learns what is wrong first. */
  async function answerFor(one: Made, c: HonoContext): Promise<Response> {
    const state = stateOf(c);
    const request = c.req.raw;
    const signal = request.method === "GET" ? request.signal : neverStops();
    let context: Context | null = null;
    try {
      let identity: Identity | null = null;
      if (one.access !== "public") {
        const authenticate = state.built.authenticate;
        identity = authenticate === undefined ? null : await authenticate(request, signal);
        if (identity === null) {
          throw new AppError({
            kind: "unauthenticated",
            code: "unauthorized",
            message: "Unauthorized",
          });
        }
      }

      context = contextOf(state, identity, signal);
      state.context = context;

      if (typeof one.access === "function" && !(await one.access(context))) {
        alsoTell(state, context, one);
        throw new AppError({ kind: "forbidden", code: "forbidden", message: "Forbidden" });
      }

      const answer = await one.run(await inputOf(one, c, state), context, c);
      if (answer instanceof Response) return withRequestId(answer, state.requestId);
      const replied = repliedOf(answer);
      return c.json(answered(replied === null ? answer : replied.data), replied?.status ?? 200);
    } catch (error) {
      const { status, body, retryAfter } = answerTo(error, state);
      tellOf(state, status, error, context);
      if (retryAfter !== undefined) c.header("Retry-After", String(retryAfter));
      return c.json(body, status as 400);
    }
  }

  /** Tells whoever asked to know that an access was refused. It never changes the answer. */
  function alsoTell(state: State, context: Context, one: Made): void {
    if (state.refused === undefined) return;
    const telling = (async () => {
      try {
        await state.refused?.(context, { method: one.method, path: one.path });
      } catch (error) {
        context.log.log("error", "refused_failed", { error });
      }
    })();
    state.waiting.push(telling);
    alsoWaitFor(state.execution, telling);
  }

  function contextOf(state: State, identity: Identity | null, signal: AbortSignal): Context {
    const origin: Origin = identity?.origin ?? "api";
    return createContext({
      requestId: state.requestId,
      correlationId: state.correlationId,
      origin,
      log: state.log,
      actor: identity?.actor ?? null,
      ...(identity?.realActor !== undefined ? { realActor: identity.realActor } : {}),
      customerRef: identity?.customerRef ?? null,
      signal,
    });
  }

  async function inputOf(one: Made, c: HonoContext, state: State): Promise<Input> {
    const params = await checked(one.params, c.req.param());
    const query = await checked(one.query, queryOf(c));
    if (one.body === undefined && one.raw !== true) {
      return { params, query, body: undefined, rawBody: null };
    }

    if (one.body !== undefined) {
      const type = c.req.header("content-type");
      if (type === undefined || !type.toLowerCase().includes("application/json")) {
        throw new AppError({
          kind: "invalid",
          code: "content_type_invalid",
          message: "The body is not JSON",
        });
      }
    }

    const rawBody = await bytesOf(c.req.raw, state.maxBodyBytes);
    if (one.body === undefined) return { params, query, body: undefined, rawBody };

    let read: unknown;
    try {
      read = JSON.parse(new TextDecoder().decode(rawBody));
    } catch {
      throw new AppError({
        kind: "invalid",
        code: "json_invalid",
        message: "The body is not JSON",
      });
    }
    return { params, query, body: await checked(one.body, read), rawBody };
  }

  /** What an application may not ask of the adapter. */
  function refuseWrongRoutes(routes: readonly Made[]): void {
    const seen = new Set<string>();
    for (const one of routes) {
      if (!one.path.startsWith("/")) {
        throw new AppError({
          kind: "not_configured",
          code: "route_invalid",
          message: `A path starts with a slash: ${one.method} ${one.path}`,
        });
      }
      if (one.path === HEALTH) {
        throw new AppError({
          kind: "not_configured",
          code: "route_reserved",
          message: `${HEALTH} belongs to the adapter`,
        });
      }
      const key = `${one.method} ${one.path}`;
      if (seen.has(key)) {
        throw new AppError({
          kind: "not_configured",
          code: "route_repeated",
          message: `Two routes answer the same: ${key}`,
        });
      }
      seen.add(key);
    }
  }

  /**
   * The answer, carrying the id of the request.
   *
   * A `Response` that came from somewhere else has a header list that cannot be written:
   * everything a `fetch` answered, and everything `Response.redirect` makes. Writing the
   * id into one of those throws, and a route that hands back what another system said —
   * a proxy, a file of a store, a redirect to a sign-in — used to answer 500 for it. So
   * the answer is copied when it has to be, with its body passed along as it is.
   */
  function withRequestId(answer: Response, requestId: string): Response {
    try {
      answer.headers.set("X-Request-Id", requestId);
      return answer;
    } catch {
      const headers = new Headers(answer.headers);
      headers.set("X-Request-Id", requestId);
      return new Response(answer.body, {
        status: answer.status,
        statusText: answer.statusText,
        headers,
      });
    }
  }

  /**
   * Closes what the request opened, after the platform has what it was given to wait for.
   *
   * The order matters: a promise handed to `waitUntil()` is still running when the answer
   * has gone out, and it may be using the very connection that is about to close. Closing
   * first would take the ground from under it.
   */
  async function endTheContext(state: State, context: Context): Promise<void> {
    if (state.waiting.length > 0) await Promise.allSettled(state.waiting);
    await endContext(context);
  }

  /**
   * The same answer, which ends its context when the last byte has gone out, or when the
   * client left before it did.
   *
   * A body is not sent when the route returns: it is sent while the client reads it. Ending
   * at the return would close a connection a stream is still reading from. So the body is
   * passed through, and the end is what follows it — whether it ended or was cut short.
   * With no body there is nothing to wait for.
   */
  function endingWith(answer: Response, state: State): Response {
    // Read once, here: this is the one place that knows whether a route ever had a
    // context, and passing it on keeps `endTheContext` from asking the same thing again.
    const context = state.context;
    if (context === null) return answer;
    const ending = (): void => alsoWaitFor(state.execution, endTheContext(state, context));
    const body = answer.body;
    if (body === null) {
      ending();
      return answer;
    }
    const passing = new TransformStream<Uint8Array, Uint8Array>();
    void body
      .pipeTo(passing.writable)
      .catch(() => undefined)
      .finally(ending);
    return new Response(passing.readable, {
      status: answer.status,
      statusText: answer.statusText,
      headers: answer.headers,
    });
  }

  function headOf(answer: Response): Response {
    return new Response(null, {
      status: answer.status,
      statusText: answer.statusText,
      headers: answer.headers,
    });
  }

  function jsonAnswer(body: unknown, status: number, requestId: string): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=UTF-8",
        "cache-control": "no-store",
        "x-request-id": requestId,
      },
    });
  }

  async function answerTheRequest(
    request: Request,
    bindings: Bindings,
    execution: unknown,
  ): Promise<Response> {
    const requestId = options.ids?.next() ?? crypto.randomUUID();
    const sent =
      options.correlationHeader === undefined
        ? null
        : request.headers.get(options.correlationHeader);
    const correlationId = sent !== null && CORRELATION.test(sent) ? sent : requestId;
    const log = options.log.with({ requestId, correlationId });
    const url = new URL(request.url);
    const wanted = request.method === "HEAD" ? "GET" : request.method;

    let config: LoadedConfig<Config>;
    try {
      config = await once(configs, bindings, () => options.config(bindings));
      void config;
    } catch (error) {
      log.log("error", "request_failed", { status: 503, error });
      reportTo(options.report, log, error, { phase: "config", context: null });
      return jsonAnswer(
        refusedWith({
          code: isAppError(error) ? error.code : "config_invalid",
          message: "Service not configured",
          requestId,
        }),
        503,
        requestId,
      );
    }

    if (url.pathname === HEALTH && wanted === "GET") {
      return jsonAnswer(answered({ status: "ok" }), 200, requestId);
    }

    let ready: { app: App; hono: Hono };
    try {
      ready = await readyOf(bindings);
    } catch (error) {
      log.log("error", "request_failed", { status: 503, error });
      reportTo(options.report, log, error, { phase: "start", context: null });
      return jsonAnswer(
        refusedWith({ code: "start_failed", message: "Service not started", requestId }),
        503,
        requestId,
      );
    }

    const state: State = {
      requestId,
      correlationId,
      log,
      report: options.report,
      refused: options.refused,
      maxBodyBytes,
      execution,
      built: ready.app,
      context: null,
      waiting: [],
    };

    // HEAD answers as the GET of the same path, with no body.
    const asked =
      request.method === "HEAD"
        ? new Request(request.url, { method: "GET", headers: request.headers })
        : request;
    states.set(asked, state);

    const fromHono = await ready.hono.fetch(asked, bindings, execution as undefined);
    // Also where a Response of another system is copied, so what follows can write to it.
    const answer = withRequestId(fromHono, requestId);
    if (
      !answer.headers.has("Cache-Control") &&
      answer.headers.get("content-type")?.includes("json")
    ) {
      answer.headers.set("Cache-Control", "no-store");
    }
    return endingWith(request.method === "HEAD" ? headOf(answer) : answer, state);
  }

  return {
    async start(bindings: Bindings): Promise<App> {
      return (await readyOf(bindings)).app;
    },
    fetch(request: Request, bindings: Bindings, execution?: unknown): Promise<Response> {
      const answering = answerTheRequest(request, bindings, execution);
      if (request.method !== "GET" && request.method !== "HEAD") {
        alsoWaitFor(execution, answering);
      }
      return answering;
    },
  };
}
