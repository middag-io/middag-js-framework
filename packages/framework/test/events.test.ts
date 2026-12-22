import { expect, test } from "vitest";
import { createApplication } from "../src/application.js";
import { createContext } from "../src/context.js";
import type { Context } from "../src/context.js";
import { defineEvent, on } from "../src/events.js";
import type { Events } from "../src/events.js";
import { isAppError } from "../src/errors.js";
import type { AppError } from "../src/errors.js";
import { memoryLogger } from "../src/testing.js";

const invoicePaid = defineEvent<{ invoiceId: string }>("invoice_paid");
const receiptSent = defineEvent<{ invoiceId: string }>("receipt_sent");

function aContext(requestId = "req_1"): Context {
  return createContext({ requestId, origin: "api", log: memoryLogger() });
}

async function refusedBy(work: Promise<unknown>): Promise<AppError> {
  try {
    await work;
  } catch (error) {
    expect(isAppError(error)).toBe(true);
    return error as AppError;
  }
  throw new Error("emit answered where it had to refuse");
}

test("an event carries its name and nothing else", () => {
  expect(invoicePaid.name).toBe("invoice_paid");
  expect(Object.isFrozen(invoicePaid)).toBe(true);
});

test("the listeners run one after the other, in the order of the modules", async () => {
  const ran: string[] = [];
  const events = eventsOf([
    {
      name: "billing",
      listeners: [
        on(invoicePaid, async ({ invoiceId }) => {
          ran.push(`billing:${invoiceId}`);
        }),
      ],
    },
    {
      name: "support",
      listeners: [
        on(invoicePaid, async () => {
          ran.push("support");
        }),
        on(invoicePaid, async () => {
          ran.push("support again");
        }),
      ],
    },
  ]);

  await events.emit(invoicePaid, { invoiceId: "inv_1" }, aContext());
  expect(ran).toEqual(["billing:inv_1", "support", "support again"]);
});

test("one after the other means one waits for the one before it", async () => {
  const ran: string[] = [];
  const events = eventsOf([
    {
      name: "slow",
      listeners: [
        on(invoicePaid, async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          ran.push("slow");
        }),
      ],
    },
    {
      name: "quick",
      listeners: [
        on(invoicePaid, async () => {
          ran.push("quick");
        }),
      ],
    },
  ]);

  await events.emit(invoicePaid, { invoiceId: "inv_1" }, aContext());
  expect(ran).toEqual(["slow", "quick"]);
});

test("the first listener that fails stops the others, and its error comes out", async () => {
  const ran: string[] = [];
  const events = eventsOf([
    {
      name: "first",
      listeners: [
        on(invoicePaid, async () => {
          ran.push("first");
          throw new Error("the first one broke");
        }),
      ],
    },
    {
      name: "second",
      listeners: [
        on(invoicePaid, async () => {
          ran.push("second");
        }),
      ],
    },
  ]);

  await expect(events.emit(invoicePaid, { invoiceId: "inv_1" }, aContext())).rejects.toThrow(
    "the first one broke",
  );
  expect(ran).toEqual(["first"]);
});

test("an event with no listener does nothing", async () => {
  const events = eventsOf([{ name: "alone" }]);
  await expect(
    events.emit(invoicePaid, { invoiceId: "inv_1" }, aContext()),
  ).resolves.toBeUndefined();
});

test("a listener that emits what it is handling is refused", async () => {
  const events = eventsOf([
    {
      name: "billing",
      listeners: [
        on(invoicePaid, async (payload, context) => {
          await events.emit(invoicePaid, payload, context);
        }),
      ],
    },
  ]);

  const error = await refusedBy(events.emit(invoicePaid, { invoiceId: "inv_1" }, aContext()));
  expect(error.kind).toBe("internal");
  expect(error.code).toBe("event_circular");
  expect(error.message).toContain("invoice_paid");
});

test("a circle through two events is refused, and the message says the way round", async () => {
  const events = eventsOf([
    {
      name: "billing",
      listeners: [
        on(invoicePaid, async (payload, context) => {
          await events.emit(receiptSent, payload, context);
        }),
        on(receiptSent, async (payload, context) => {
          await events.emit(invoicePaid, payload, context);
        }),
      ],
    },
  ]);

  const error = await refusedBy(events.emit(invoicePaid, { invoiceId: "inv_1" }, aContext()));
  expect(error.code).toBe("event_circular");
  expect(error.message).toContain("invoice_paid > receipt_sent > invoice_paid");
});

test("the same event twice in a row, one after the other, is not a circle", async () => {
  // A chain that is not cleared when an emit ends would call this a circle.
  const ran: string[] = [];
  const events = eventsOf([
    {
      name: "billing",
      listeners: [
        on(invoicePaid, async () => {
          ran.push("once");
        }),
      ],
    },
  ]);
  const context = aContext();
  await events.emit(invoicePaid, { invoiceId: "inv_1" }, context);
  await events.emit(invoicePaid, { invoiceId: "inv_2" }, context);
  expect(ran).toEqual(["once", "once"]);
});

test("two requests emitting the same event at the same time do not see each other", async () => {
  // The chain belongs to the context. Kept anywhere else, this is where it shows: the
  // second request would be told it is a circle because the first one is still inside.
  const letFirstGo: (() => void)[] = [];
  const ran: string[] = [];
  const events = eventsOf([
    {
      name: "billing",
      listeners: [
        on(invoicePaid, async (payload, context) => {
          ran.push(`start ${context.requestId}`);
          await new Promise<void>((resolve) => letFirstGo.push(resolve));
          ran.push(`end ${context.requestId}`);
        }),
      ],
    },
  ]);

  const first = events.emit(invoicePaid, { invoiceId: "inv_1" }, aContext("req_1"));
  const second = events.emit(invoicePaid, { invoiceId: "inv_2" }, aContext("req_2"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(ran).toEqual(["start req_1", "start req_2"]);

  for (const go of letFirstGo) go();
  await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
  expect(ran).toEqual(["start req_1", "start req_2", "end req_1", "end req_2"]);
});

test("a listener of one module reaches an event of another without importing it", async () => {
  const seen: unknown[] = [];
  const events = eventsOf([
    { name: "support", listeners: [on(invoicePaid, async (payload) => void seen.push(payload))] },
  ]);
  await events.emit(invoicePaid, { invoiceId: "inv_7" }, aContext());
  expect(seen).toEqual([{ invoiceId: "inv_7" }]);
});

/** The events of an application made of these modules. */
function eventsOf(modules: Parameters<typeof createApplication>[0]["modules"]): Events {
  return createApplication({ modules }).events;
}

test("an event emitted while the application is being built is refused, and says so", async () => {
  const heard: unknown[] = [];
  let refused: unknown = null;

  const application = createApplication({
    modules: [
      {
        name: "support",
        listeners: [on(invoicePaid, async (payload) => void heard.push(payload))],
      },
      (events) => {
        refused = events
          .emit(invoicePaid, { invoiceId: "while_building" }, aContext())
          .then(() => "it answered")
          .catch((error: unknown) => error);
        return { name: "eager" };
      },
    ],
  });

  const error = (await refused) as AppError;
  expect(isAppError(error)).toBe(true);
  expect(error.code).toBe("event_while_building");
  expect(error.kind).toBe("internal");
  expect(error.message).toContain("invoice_paid");

  // And the application is not deaf afterwards: the refusal costs that one emission only.
  await application.events.emit(invoicePaid, { invoiceId: "inv_1" }, aContext());
  await application.events.emit(invoicePaid, { invoiceId: "inv_2" }, aContext());
  expect(heard).toEqual([{ invoiceId: "inv_1" }, { invoiceId: "inv_2" }]);
});

test("a module given the events of its application emits once the application is made", async () => {
  const heard: unknown[] = [];
  const application = createApplication({
    modules: [
      {
        name: "support",
        listeners: [on(invoicePaid, async (payload) => void heard.push(payload))],
      },
      (events) => ({
        name: "billing",
        listeners: [
          on(receiptSent, async (payload, context) => {
            await events.emit(invoicePaid, payload, context);
          }),
        ],
      }),
    ],
  });

  await application.events.emit(receiptSent, { invoiceId: "inv_9" }, aContext());
  expect(heard).toEqual([{ invoiceId: "inv_9" }]);
});
