import { expect, test } from "vitest";
import { createApplication } from "../src/application.js";
import type { Module } from "../src/application.js";
import { isAppError } from "../src/errors.js";
import type { AppError } from "../src/errors.js";
import { createContext } from "../src/context.js";
import type { Context } from "../src/context.js";
import { defineEvent, on } from "../src/events.js";
import type { Events } from "../src/events.js";
import { memoryLogger } from "../src/testing.js";

function aContext(): Context {
  return createContext({ requestId: "req_1", origin: "job", log: memoryLogger() });
}

const started = defineEvent<null>("started");

function refusedBy(make: () => unknown): AppError {
  try {
    make();
  } catch (error) {
    expect(isAppError(error)).toBe(true);
    return error as AppError;
  }
  throw new Error("createApplication answered where it had to refuse");
}

function namesOf(modules: readonly Module[]): string[] {
  return modules.map((one) => one.name);
}

test("a name that is not snake_case is refused", () => {
  for (const name of ["Billing", "bill ing", "bill-ing", "", "_billing", "billing_", "1billing"]) {
    const error = refusedBy(() => createApplication({ modules: [{ name }] }));
    expect(error.kind).toBe("not_configured");
    expect(error.code).toBe("module_name_invalid");
    expect(error.message).toContain(name === "" ? "" : name);
  }
  expect(namesOf(createApplication({ modules: [{ name: "billing_2" }] }).modules)).toEqual([
    "billing_2",
  ]);
});

test("a repeated name is refused, and the message says which", () => {
  const error = refusedBy(() =>
    createApplication({ modules: [{ name: "billing" }, { name: "support" }, { name: "billing" }] }),
  );
  expect(error.code).toBe("module_repeated");
  expect(error.message).toContain("billing");
  expect(error.message).not.toContain("support");
});

test("a required module that is not in the list is refused", () => {
  const error = refusedBy(() =>
    createApplication({ modules: [{ name: "billing", requires: ["invoices", "support"] }] }),
  );
  expect(error.code).toBe("module_missing");
  expect(error.message).toContain("invoices");
  expect(error.message).toContain("support");
  expect(error.message).toContain("billing");
});

test("a circle is refused, and the message says the way round", () => {
  const error = refusedBy(() =>
    createApplication({
      modules: [
        { name: "a", requires: ["b"] },
        { name: "b", requires: ["a"] },
      ],
    }),
  );
  expect(error.code).toBe("module_circular");
  expect(error.message).toContain("a > b > a");
});

test("a module that requires itself is a circle too", () => {
  const error = refusedBy(() => createApplication({ modules: [{ name: "a", requires: ["a"] }] }));
  expect(error.code).toBe("module_circular");
  expect(error.message).toContain("a > a");
});

test("two health checks with the same name are refused at the start", () => {
  const error = refusedBy(() =>
    createApplication({
      modules: [
        { name: "billing", health: [{ name: "database", run: async () => "passed" }] },
        { name: "support", health: [{ name: "database", run: async () => "passed" }] },
      ],
    }),
  );
  expect(error.kind).toBe("not_configured");
  expect(error.code).toBe("health_check_repeated");
  expect(error.message).toContain("database");
});

test("a module comes after what it requires, and the rest keeps the order of the list", () => {
  const application = createApplication({
    modules: [
      { name: "billing", requires: ["invoices"] },
      { name: "support" },
      { name: "invoices" },
      { name: "reports", requires: ["billing", "support"] },
    ],
  });
  expect(namesOf(application.modules)).toEqual(["invoices", "billing", "support", "reports"]);
});

test("a list with no requirement at all keeps its order", () => {
  const names = ["one", "two", "three", "four"];
  const application = createApplication({ modules: names.map((name) => ({ name })) });
  expect(namesOf(application.modules)).toEqual(names);
});

test("the order is stable, whatever order the same list comes in", () => {
  const first = createApplication({
    modules: [{ name: "a", requires: ["b"] }, { name: "b", requires: ["c"] }, { name: "c" }],
  });
  expect(namesOf(first.modules)).toEqual(["c", "b", "a"]);
  const again = createApplication({
    modules: [{ name: "a", requires: ["b"] }, { name: "b", requires: ["c"] }, { name: "c" }],
  });
  expect(namesOf(again.modules)).toEqual(namesOf(first.modules));
});

test("the routes come in the order of the modules", () => {
  const application = createApplication<string>({
    modules: [
      { name: "billing", requires: ["invoices"], routes: ["POST /invoices/:id/pay"] },
      { name: "invoices", routes: ["GET /invoices", "POST /invoices"] },
    ],
  });
  expect(application.routes).toEqual(["GET /invoices", "POST /invoices", "POST /invoices/:id/pay"]);
});

test("the application and its lists cannot be changed", () => {
  const application = createApplication<string>({
    modules: [{ name: "billing", routes: ["GET /invoices"] }],
  });

  expect(() => {
    (application as { routes: unknown }).routes = [];
  }).toThrow(TypeError);
  expect(() => (application.routes as string[]).push("GET /other")).toThrow(TypeError);
  expect(() => (application.modules as Module[]).push({ name: "other" })).toThrow(TypeError);
  expect(() => {
    (application.modules[0] as { name: string }).name = "other";
  }).toThrow(TypeError);
});

test("the list that was given does not reach the application", () => {
  // What protects here is that the ordering builds a new list; there is no copy before
  // it that would do the same work twice.
  const modules: Module[] = [{ name: "billing" }];
  const application = createApplication({ modules });
  modules.push({ name: "later" });
  expect(namesOf(application.modules)).toEqual(["billing"]);
});

test("a module with listeners and no routes is a module all the same", () => {
  const application = createApplication({
    modules: [{ name: "support", listeners: [on(started, async () => undefined)] }],
  });
  expect(application.routes).toEqual([]);
  expect(namesOf(application.modules)).toEqual(["support"]);
});

test("the lists inside a module cannot be changed either", () => {
  // The module object being frozen is not enough: what it holds is what gets read.
  const application = createApplication<string>({
    modules: [
      { name: "invoices" },
      {
        name: "billing",
        requires: ["invoices"],
        routes: ["GET /invoices"],
        listeners: [on(started, async () => undefined)],
        health: [{ name: "database", run: async () => "passed" }],
      },
    ],
  });
  const billing = application.modules[1]!;

  expect(() => (billing.requires as string[]).push("other")).toThrow(TypeError);
  expect(() => (billing.routes as string[]).push("GET /other")).toThrow(TypeError);
  expect(() => (billing.listeners as unknown[]).push(1)).toThrow(TypeError);
  expect(() => (billing.health as unknown[]).pop()).toThrow(TypeError);
});

test("the lists that were given are copied, and are left as they were", () => {
  const requires: string[] = [];
  const routes = ["GET /invoices"];
  const application = createApplication<string>({
    modules: [{ name: "billing", requires, routes }],
  });

  expect(Object.isFrozen(requires)).toBe(false);
  expect(Object.isFrozen(routes)).toBe(false);
  routes.push("GET /later");
  expect(application.modules[0]?.routes).toEqual(["GET /invoices"]);
  expect(application.routes).toEqual(["GET /invoices"]);
});

test("a module that has to emit is given the events of the application it joins", async () => {
  // Without this, a project makes the application, then reaches back into a module it had
  // already made, with a `let` that lies about when it was filled in.
  const seen: string[] = [];
  const noteCreated = defineEvent<{ noteId: string }>("note_created");

  const notes = (events: Events): Module => ({
    name: "notes",
    listeners: [],
    // What a route would call. It runs after the application exists, never before.
    health: [
      {
        name: "emits",
        run: async () => {
          await events.emit(noteCreated, { noteId: "note_1" }, aContext());
          return "passed";
        },
      },
    ],
  });

  const activity: Module = {
    name: "activity",
    listeners: [on(noteCreated, async ({ noteId }) => void seen.push(noteId))],
  };

  const application = createApplication({ modules: [notes, activity] });
  await application.health(new AbortController().signal);

  expect(seen).toEqual(["note_1"]);
  expect(namesOf(application.modules)).toEqual(["notes", "activity"]);
});

test("the events a module is given are the events of that application, and of no other", async () => {
  const noteCreated = defineEvent<{ noteId: string }>("note_created");
  const seen: string[] = [];
  const emitter = (where: string) => (events: Events) => ({
    name: "notes",
    health: [
      {
        name: "emits",
        run: async (): Promise<"passed"> => {
          await events.emit(noteCreated, { noteId: where }, aContext());
          return "passed";
        },
      },
    ],
  });
  const hearing = (where: string): Module => ({
    name: "activity",
    listeners: [on(noteCreated, async () => void seen.push(where))],
  });

  const first = createApplication({ modules: [emitter("first"), hearing("first")] });
  const second = createApplication({ modules: [emitter("second"), hearing("second")] });

  await first.health(new AbortController().signal);
  expect(seen).toEqual(["first"]);
  await second.health(new AbortController().signal);
  expect(seen).toEqual(["first", "second"]);
});

test("a module given as a function is refused by the same rules as any other", () => {
  const error = refusedBy(() =>
    createApplication({ modules: [() => ({ name: "Not Snake Case" })] }),
  );
  expect(error.code).toBe("module_name_invalid");
});

test("a listener added by a module given as a function is heard", async () => {
  const seen: string[] = [];
  const noteCreated = defineEvent<null>("note_created");
  const application = createApplication({
    modules: [
      () => ({
        name: "activity",
        listeners: [on(noteCreated, async () => void seen.push("heard"))],
      }),
    ],
  });
  await application.events.emit(noteCreated, null, aContext());
  expect(seen).toEqual(["heard"]);
});

test("a health check of an application is a copy, and its name cannot be rewritten", async () => {
  const given = { name: "db", run: async (): Promise<"passed"> => "passed" };
  const application = createApplication({ modules: [{ name: "store", health: [given] }] });
  const [check] = application.modules[0]?.health ?? [];

  expect(check?.name).toBe("db");
  expect(check).not.toBe(given);
  expect(() => {
    (check as { name: string }).name = "something_else";
  }).toThrow(TypeError);
});

test("renaming the check a project kept never moves the key of the report", async () => {
  const given = { name: "db", run: async (): Promise<"passed"> => "passed" };
  const application = createApplication({ modules: [{ name: "store", health: [given] }] });

  given.name = "something_else";
  const answer = await application.health(new AbortController().signal);

  expect(Object.keys(answer.checks)).toEqual(["db"]);
  expect(answer.status).toBe("passed");
});

test("a copied health check still runs as the project wrote it", async () => {
  const counter = {
    name: "db",
    calls: 0,
    async run(): Promise<"passed"> {
      this.calls += 1;
      return "passed";
    },
  };
  const application = createApplication({ modules: [{ name: "store", health: [counter] }] });

  await application.health(new AbortController().signal);

  expect(counter.calls).toBe(1);
});
