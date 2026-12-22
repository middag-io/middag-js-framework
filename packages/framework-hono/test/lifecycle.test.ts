import { AppError, createApplication } from "@middag-io/framework";
import { expect, test } from "vitest";
import { reply, route } from "../src/index.js";
import type { Built, Route } from "../src/index.js";
import { bodyOf, harnessOf, ok } from "./harness.js";

test("health answers while build throws, and calls neither build nor the checks", async () => {
  let built = 0;
  const app = harnessOf({
    build: async () => {
      built += 1;
      throw new Error("the application did not start");
    },
  });

  const health = await app.fetch(new Request("https://x/health"));
  expect(health.status).toBe(200);
  expect(await bodyOf(health)).toEqual({ success: true, data: { status: "ok" }, error: null });
  expect(built).toBe(0);

  const other = await app.fetch(new Request("https://x/v1/ok"));
  expect(other.status).toBe(503);
  expect((await bodyOf(other))["error"]).toMatchObject({ code: "start_failed" });
});

test("health answers while a check of a module fails, and never runs it", async () => {
  let ran = 0;
  const app = harnessOf({
    build: async () => ({
      application: createApplication<Route>({
        modules: [
          {
            name: "notes",
            health: [
              {
                name: "database",
                run: async () => {
                  ran += 1;
                  return "failed";
                },
              },
            ],
          },
        ],
      }),
    }),
  });

  expect((await app.fetch(new Request("https://x/health"))).status).toBe(200);
  expect(ran).toBe(0);
});

test("a setting that is missing answers 503 everywhere, and the value is not in it", async () => {
  const app = harnessOf({ routes: [ok], bindings: { APP_NAME: "" } });

  for (const path of ["/health", "/v1/ok"]) {
    const answer = await app.fetch(new Request(`https://x${path}`));
    expect(answer.status, path).toBe(503);
    expect((await bodyOf(answer))["error"]).toMatchObject({ code: "config_invalid" });
  }
  expect(app.lines.some((line) => line["event"] === "request_failed")).toBe(true);
});

test("a configuration that failed is not kept, and the same bindings answer once it is fixed", async () => {
  const bindings: Record<string, unknown> = { APP_NAME: "" };
  const app = harnessOf({ routes: [ok], bindings });

  expect((await app.fetch(new Request("https://x/v1/ok"))).status).toBe(503);
  bindings["APP_NAME"] = "fixed";
  expect((await app.fetch(new Request("https://x/v1/ok"))).status).toBe(200);
});

test("build runs once for ten requests at the same time, and again after one that threw", async () => {
  let builds = 0;
  let breaks = true;
  const app = harnessOf({
    build: async () => {
      builds += 1;
      if (breaks) throw new Error("not yet");
      return {
        application: createApplication<Route>({ modules: [{ name: "notes", routes: [ok] }] }),
      };
    },
  });

  await Promise.all(Array.from({ length: 10 }, () => app.fetch(new Request("https://x/v1/ok"))));
  expect(builds).toBe(1);

  breaks = false;
  expect((await app.fetch(new Request("https://x/v1/ok"))).status).toBe(200);
  expect(builds).toBe(2);

  await Promise.all(Array.from({ length: 10 }, () => app.fetch(new Request("https://x/v1/ok"))));
  expect(builds).toBe(2);
});

test("two bindings objects do not share the configuration", async () => {
  const first = harnessOf({ routes: [ok], bindings: { APP_NAME: "one" } });
  const second = harnessOf({ routes: [ok], bindings: { APP_NAME: "" } });
  expect((await first.fetch(new Request("https://x/v1/ok"))).status).toBe(200);
  expect((await second.fetch(new Request("https://x/v1/ok"))).status).toBe(503);
});

test("start gives the same object that fetch uses, and build ran once", async () => {
  const app = harnessOf({ routes: [ok] });
  const before = await app.start();
  await app.fetch(new Request("https://x/v1/ok"));
  const after = await app.start();

  expect(after).toBe(before);
  expect(app.built()).toBe(1);
});

test("start throws what the configuration or the build threw", async () => {
  const wrong = harnessOf({ routes: [ok], bindings: { APP_NAME: "" } });
  await expect(wrong.start()).rejects.toThrow(AppError);

  const angry = harnessOf({
    build: async () => {
      throw new Error("the application did not start");
    },
  });
  await expect(angry.start()).rejects.toThrow("the application did not start");
});

test("two routes that answer the same, a route at /health, and a path with no slash", async () => {
  const twice = [
    route({ method: "GET", path: "/v1/same", access: "public", run: async () => null }),
    route({ method: "GET", path: "/v1/same", access: "public", run: async () => null }),
  ];
  const reserved = [
    route({ method: "GET", path: "/health", access: "public", run: async () => null }),
  ];
  const noSlash = [
    route({ method: "GET", path: "v1/notes", access: "public", run: async () => null }),
  ];

  for (const [routes, code] of [
    [twice, "route_repeated"],
    [reserved, "route_reserved"],
    [noSlash, "route_invalid"],
  ] as const) {
    const app = harnessOf({ routes });
    await expect(app.start()).rejects.toMatchObject({ code });
    const answer = await app.fetch(new Request("https://x/v1/ok"));
    expect(answer.status).toBe(503);
  }
});

test("HEAD answers as the GET, with no body", async () => {
  const app = harnessOf({ routes: [ok] });
  const head = await app.fetch(new Request("https://x/v1/ok", { method: "HEAD" }));
  const get = await app.fetch(new Request("https://x/v1/ok"));

  expect(head.status).toBe(get.status);
  expect(head.headers.get("content-type")).toBe(get.headers.get("content-type"));
  expect(await head.text()).toBe("");
});

test("a header set in run goes out, with the envelope and with reply", async () => {
  const headed = route({
    method: "GET",
    path: "/v1/headed",
    access: "public",
    run: async (_input, _context, c) => {
      c.header("X-Thing", "yes");
      return { seen: true };
    },
  });
  const replied = route({
    method: "POST",
    path: "/v1/replied",
    access: "public",
    run: async (_input, _context, c) => {
      c.header("X-Thing", "also");
      return reply(201, { made: true });
    },
  });
  const app = harnessOf({ routes: [headed, replied] });

  const first = await app.fetch(new Request("https://x/v1/headed"));
  expect(first.headers.get("X-Thing")).toBe("yes");
  expect((await bodyOf(first))["data"]).toEqual({ seen: true });

  const second = await app.fetch(new Request("https://x/v1/replied", { method: "POST" }));
  expect(second.status).toBe(201);
  expect(second.headers.get("X-Thing")).toBe("also");
});

test("what run returns becomes data, and undefined becomes null", async () => {
  const nothing = route({
    method: "GET",
    path: "/v1/nothing",
    access: "public",
    run: async () => undefined,
  });
  const app = harnessOf({ routes: [nothing] });
  expect(await bodyOf(await app.fetch(new Request("https://x/v1/nothing")))).toEqual({
    success: true,
    data: null,
    error: null,
  });
});

test("a Response that run returns goes out as it is, with only the id added", async () => {
  const itsOwn = route({
    method: "GET",
    path: "/v1/own",
    access: "public",
    run: async () =>
      new Response("plain", { status: 206, headers: { "content-type": "text/plain" } }),
  });
  const app = harnessOf({ routes: [itsOwn] });
  const answer = await app.fetch(new Request("https://x/v1/own"));

  expect(answer.status).toBe(206);
  expect(await answer.text()).toBe("plain");
  expect(answer.headers.get("X-Request-Id")).not.toBeNull();
  expect(answer.headers.get("Cache-Control")).toBeNull();
});

const saying = route({
  method: "GET",
  path: "/v1/saying",
  access: "public",
  run: async (_input, context) => {
    context.log.log("info", "it_ran");
    return null;
  },
});

/** The correlation of the line a route wrote, which is where the value has to land. */
async function correlationOf(app: ReturnType<typeof harnessOf>, header?: string): Promise<unknown> {
  await app.fetch(
    new Request(
      "https://x/v1/saying",
      header === undefined ? {} : { headers: { "X-Correlation-Id": header } },
    ),
  );
  const said = app.lines.find((line) => line["event"] === "it_ran");
  return said?.["correlationId"];
}

test("with no option, the header of correlation is ignored", async () => {
  const app = harnessOf({ routes: [saying] });
  const correlation = await correlationOf(app, "cor_1");
  expect(correlation).not.toBe("cor_1");
  // It falls back to the request, which is what travels when nobody says otherwise.
  expect(correlation).toBe(app.lines[0]?.["requestId"]);
});

test("with the option, a good value reaches the log", async () => {
  const app = harnessOf({ routes: [saying], correlationHeader: "X-Correlation-Id" });
  expect(await correlationOf(app, "cor_1")).toBe("cor_1");
});

test("with the option, a value that could not travel is ignored", async () => {
  for (const wrong of ["no spaces allowed", "", "x".repeat(65), "a/b"]) {
    const app = harnessOf({ routes: [saying], correlationHeader: "X-Correlation-Id" });
    const correlation = await correlationOf(app, wrong);
    expect(correlation, wrong).not.toBe(wrong);
    expect(correlation).toBe(app.lines[0]?.["requestId"]);
  }
});

test("the signal of a GET stops when the caller leaves, and that of a POST does not", async () => {
  const seen: Record<string, boolean> = {};
  const watching = (method: "GET" | "POST"): ReturnType<typeof route> =>
    route({
      method,
      path: `/v1/${method.toLowerCase()}`,
      access: "public",
      run: async (_input, context) => {
        seen[method] = context.signal.aborted;
        return null;
      },
    });
  const app = harnessOf({ routes: [watching("GET"), watching("POST")] });

  // The local runtime of Workers does not say that a caller left, so the test says it.
  const leftGet = AbortSignal.abort();
  await app.fetch(new Request("https://x/v1/get", { signal: leftGet }));
  expect(seen["GET"]).toBe(true);

  const leftPost = AbortSignal.abort();
  await app.fetch(new Request("https://x/v1/post", { method: "POST", signal: leftPost }));
  expect(seen["POST"]).toBe(false);
});

test("a POST gives its promise to waitUntil, a GET does not, and without one both answer", async () => {
  const waited: Promise<unknown>[] = [];
  const execution = { waitUntil: (promise: Promise<unknown>) => void waited.push(promise) };
  let ran = false;
  const writing = route({
    method: "POST",
    path: "/v1/writing",
    access: "public",
    run: async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      ran = true;
      return null;
    },
  });
  const app = harnessOf({ routes: [writing, ok] });

  const answer = await app.fetch(
    new Request("https://x/v1/writing", { method: "POST" }),
    execution,
  );
  expect(answer.status).toBe(200);
  expect(waited).toHaveLength(1);
  // The promise it was given ends after `run()`, and not before.
  await waited[0];
  expect(ran).toBe(true);

  await app.fetch(new Request("https://x/v1/ok"), execution);
  expect(waited).toHaveLength(1);

  expect((await app.fetch(new Request("https://x/v1/writing", { method: "POST" }))).status).toBe(
    200,
  );
  expect((await app.fetch(new Request("https://x/v1/ok"))).status).toBe(200);
});

test("a configuration that fails with what is not an AppError still says config_invalid", async () => {
  const { createHttpApp } = await import("../src/index.js");
  const { memoryLogger } = await import("@middag-io/framework/testing");
  const log = memoryLogger();
  const app = createHttpApp<Record<string, unknown>, { APP_NAME: string }, Built>({
    log,
    config: async () => {
      throw new Error("the vault did not answer");
    },
    build: async () => ({ application: createApplication<Route>({ modules: [] }) }),
  });

  const answer = await app.fetch(new Request("https://x/v1/ok"), {});
  expect(answer.status).toBe(503);
  const body = await bodyOf(answer);
  expect(body["error"]).toMatchObject({ code: "config_invalid" });
  expect(JSON.stringify(body)).not.toContain("vault");
});
