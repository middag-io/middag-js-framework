import { expect, test, vi } from "vitest";
// By name, so that `exports` of the package is proved. It reads `dist/`.
import { createLogger as built } from "@middag-io/framework";
// From the source, so that what the coverage counts is what the tests run.
import { AppError } from "../src/errors.js";
import { createLogger } from "../src/log.js";
import type { LogLevel, Logger } from "../src/log.js";
import { secret } from "../src/secret.js";

type Written = { level: LogLevel; line: string };

/** A logger that writes nowhere but into a list, which is how every test reads it. */
function writingLogger(options: Omit<Parameters<typeof createLogger>[0], "write"> = {}): {
  logger: Logger;
  written: Written[];
  line: () => Record<string, unknown>;
  text: () => string;
} {
  const written: Written[] = [];
  const logger = createLogger({
    ...options,
    write: (level, line) => written.push({ level, line }),
  });
  const text = (): string => written[written.length - 1]?.line ?? "";
  return { logger, written, text, line: () => JSON.parse(text()) as Record<string, unknown> };
}

const HIDDEN = [
  "token",
  "secret",
  "password",
  "passwd",
  "pwd",
  "apikey",
  "privatekey",
  "credential",
  "authorization",
  "cookie",
  "sessionid",
  "signature",
  "cardnumber",
  "cvv",
  "cvc",
  "cpf",
  "email",
  "phone",
];

/** Three spellings of the same name, which have to be hidden alike. */
function spellings(name: string): string[] {
  const head = name.slice(0, 3);
  const tail = name.slice(3);
  return [
    `${head}${tail.charAt(0).toUpperCase()}${tail.slice(1)}`,
    `${head}_${tail}`,
    `${head.toUpperCase()}-${tail.toUpperCase()}`,
  ];
}

test("a value under a name that is not hidden reaches the line as it was", () => {
  // The control of every test below: without it, a redaction that does nothing would pass
  // them all, because nothing would prove the value ever got as far as the line.
  const { logger, text, line } = writingLogger();
  logger.log("info", "control", {
    note: "PLAIN-1",
    deep: [{ inside: { note: "PLAIN-2" } }],
  });
  expect(text()).toContain("PLAIN-1");
  expect(text()).toContain("PLAIN-2");
  expect(line()["note"]).toBe("PLAIN-1");
});

test("each hidden name is hidden in three spellings, inside an object inside a list", () => {
  for (const name of HIDDEN) {
    for (const spelling of spellings(name)) {
      const { logger, text } = writingLogger();
      logger.log("info", "tried", {
        items: [{ inner: { [spelling]: "S1" } }],
        // The same value, under a name nobody hides: it has to stay.
        note: "S1 is here",
      });
      expect(text(), `${spelling} was not hidden`).not.toMatch(/"S1"/);
      expect(text(), `${spelling} hid more than itself`).toContain("S1 is here");
      expect(text()).toContain("[redacted]");
    }
  }
});

test("a hidden name is hidden whatever the shape of the value", () => {
  const { logger, text } = writingLogger();
  logger.log("info", "tried", {
    token: { inner: "S1" },
    secrets: ["S1", "S1"],
    passwordAge: 7,
  });
  expect(text()).not.toContain("S1");
});

const PATTERNS: Record<string, string> = {
  bearer: "Bearer abcdef0123456789",
  jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk",
  email: "someone@example.com",
  cpf: "123.456.789-09",
  phone: "+55 11 91234-5678",
  query: "https://api.example.com/v1/charge?token=abc123&cursor=9",
};

test("each pattern is hidden alone and in the middle of a sentence", () => {
  for (const [name, value] of Object.entries(PATTERNS)) {
    const bare = writingLogger();
    bare.logger.log("info", "tried", { note: value });
    expect(bare.text(), `${name} alone`).not.toContain(secretOf(name, value));

    const sentence = writingLogger();
    sentence.logger.log("info", "tried", {
      note: `the call went to ${value} and came back empty`,
    });
    expect(sentence.text(), `${name} in a sentence`).not.toContain(secretOf(name, value));
    expect(sentence.text()).toContain("came back empty");
  }
});

/** What of each pattern may never be written. The address keeps what comes before the `?`. */
function secretOf(name: string, value: string): string {
  return name === "query" ? "token=abc123" : value;
}

test("each pattern is hidden when it lies across the point where a text is cut", () => {
  for (const [name, value] of Object.entries(PATTERNS)) {
    const { logger, text } = writingLogger();
    // The value ends two characters past the cut, so cutting before hiding would leave
    // almost all of it in the line. A prefix of a token is already a leak.
    const before = 4096 - value.length + 2;
    logger.log("info", "tried", { note: `${"a".repeat(before)}${value} and the rest` });

    const sensitive = secretOf(name, value);
    const head = sensitive.slice(0, Math.max(6, sensitive.length - 3));
    expect(text(), `${name} across the cut`).not.toContain(sensitive);
    expect(text(), `${name} left its head behind the cut`).not.toContain(head);
  }
});

test("a text is cut at 4 KB, and the line is still JSON", () => {
  const { logger, line, text } = writingLogger();
  logger.log("info", "long", { note: `${"a".repeat(5000)}END` });
  expect(() => JSON.parse(text())).not.toThrow();
  expect(String(line()["note"])).toHaveLength(4096);
  expect(text()).not.toContain("END");
});

test("what only looks sensitive stays readable", () => {
  const { logger, text } = writingLogger();
  const readable = {
    when: "2026-12-22T10:30:00.000Z",
    version: "1.20.3",
    uuid: "f81d4fae-7dec-11d0-a765-00a0c91e6bf6",
    order: "ORD-2026-000123",
    port: 8080,
    ratio: 0.5,
  };
  logger.log("info", "kept", readable);
  for (const value of Object.values(readable)) {
    expect(text(), `${String(value)} was hidden`).toContain(String(value));
  }
});

test("hiding by pattern does not eat what is only prose", () => {
  // A pattern that is too wide is its own kind of failure: a log nobody can read.
  const { logger, text } = writingLogger();
  const kept = {
    asked: "did the charge go through? nobody knows yet",
    bare: "?",
    twice: "what now?? still nothing",
    handle: "the package @middag-io/framework answers",
    path: "GET /v1/charge took 120 ms",
    plus: "the total went up by +2",
  };
  logger.log("info", "prose", kept);
  for (const value of Object.values(kept)) {
    expect(text(), `${value} was eaten`).toContain(value);
  }
  expect(text()).not.toContain("[redacted]");
});

test("a Secret is always redacted, wherever it is", () => {
  const { logger, text } = writingLogger();
  logger.log("info", "tried", {
    // Not one of the hidden names, and not a known pattern: only the type says it.
    note: secret("S1"),
    deep: [{ inner: secret("S1") }],
  });
  expect(text()).not.toContain("S1");
  expect(text()).toContain("[redacted]");
});

test("an error becomes its name, message, code, stack and causes, and nothing else", () => {
  const { logger, line, text } = writingLogger();
  const deepest = new Error("the third");
  const middle = new Error("the second", { cause: deepest });
  const top = new AppError({
    kind: "dependency_failed",
    code: "provider_failed",
    message: "the first",
    cause: middle,
  });
  (top as unknown as { request: unknown }).request = { body: "S1", url: "https://x/y?z=1" };

  logger.log("error", "failed", { error: top });

  const written = line()["error"] as Record<string, unknown>;
  expect(written["name"]).toBe("AppError");
  expect(written["message"]).toBe("the first");
  expect(written["code"]).toBe("provider_failed");
  expect(typeof written["stack"]).toBe("string");
  const second = written["cause"] as Record<string, unknown>;
  expect(second["message"]).toBe("the second");
  expect((second["cause"] as Record<string, unknown>)["message"]).toBe("the third");
  // The extra property of the error is not written, and neither is what it held.
  expect(written["request"]).toBeUndefined();
  expect(text()).not.toContain("S1");
});

test("the chain of causes stops at five", () => {
  const { logger, line } = writingLogger();
  let error = new Error("cause 7");
  for (let n = 6; n >= 1; n--) error = new Error(`cause ${n}`, { cause: error });
  logger.log("error", "failed", { error });

  let written = line()["error"] as Record<string, unknown> | undefined;
  let depth = 0;
  while (written?.["cause"] !== undefined) {
    written = written["cause"] as Record<string, unknown>;
    depth += 1;
  }
  expect(depth).toBe(5);
});

test("the message and the stack of an error are hidden by pattern too", () => {
  const { logger, text } = writingLogger();
  logger.log("error", "failed", { error: new Error("the call to someone@example.com failed") });
  expect(text()).not.toContain("someone@example.com");
});

test("what cannot be written plainly is written as what it is", () => {
  const { logger, line } = writingLogger();
  const circular: Record<string, unknown> = { name: "itself" };
  circular["self"] = circular;
  const unreadable = {
    get boom(): unknown {
      throw new Error("no reading here");
    },
    fine: "yes",
  };
  const hostile = new Proxy(
    {},
    {
      ownKeys: () => {
        throw new Error("no keys here");
      },
    },
  );

  logger.log("info", "odd", {
    big: 10n,
    when: new Date("2026-12-22T10:30:00.000Z"),
    run: () => "never",
    circular,
    unreadable,
    hostile,
  });

  const written = line();
  expect(written["big"]).toBe("10");
  expect(written["when"]).toBe("2026-12-22T10:30:00.000Z");
  expect(written["run"]).toBe("[function]");
  expect((written["circular"] as Record<string, unknown>)["self"]).toBe("[circular]");
  expect((written["unreadable"] as Record<string, unknown>)["boom"]).toBe("[unreadable]");
  expect((written["unreadable"] as Record<string, unknown>)["fine"]).toBe("yes");
  expect(written["hostile"]).toBe("[unreadable]");
});

test("the same object twice is not taken for a circle", () => {
  const { logger, line } = writingLogger();
  const shared = { name: "shared" };
  logger.log("info", "twice", { one: shared, two: shared });
  expect(line()["two"]).toEqual({ name: "shared" });
});

test("a field called level or event does not change the line", () => {
  const { logger, line } = writingLogger();
  logger.log("info", "the_event", { level: "error", event: "another_event", kept: 1 });
  expect(line()["level"]).toBe("info");
  expect(line()["event"]).toBe("the_event");
  expect(line()["kept"]).toBe(1);
});

test("the fields of with win over the fields of the call, and with twice adds up", () => {
  const { logger, line } = writingLogger();
  logger
    .with({ requestId: "req_1", shared: "from with" })
    .with({ customerRef: "cus_1" })
    .log("info", "done", { shared: "from the call", own: "kept" });

  expect(line()).toMatchObject({
    level: "info",
    event: "done",
    requestId: "req_1",
    customerRef: "cus_1",
    shared: "from with",
    own: "kept",
  });
});

test("with does not change the logger it came from", () => {
  const { logger, written } = writingLogger();
  const child = logger.with({ requestId: "req_1" });
  logger.log("info", "parent");
  child.log("info", "child");
  expect(JSON.parse(written[0]!.line)).not.toHaveProperty("requestId");
  expect(JSON.parse(written[1]!.line)).toHaveProperty("requestId", "req_1");
});

test("an event that is not snake_case is written as it is, and the line says so", () => {
  const { logger, line } = writingLogger();
  logger.log("info", "Not An Event");
  expect(line()["event"]).toBe("Not An Event");
  expect(line()["eventInvalid"]).toBe(true);

  const good = writingLogger();
  good.logger.log("info", "receipt_sent");
  expect(good.line()).not.toHaveProperty("eventInvalid");
});

test("debug writes nothing unless it was asked for", () => {
  const off = writingLogger();
  off.logger.log("debug", "quiet");
  off.logger.log("info", "loud");
  expect(off.written).toHaveLength(1);

  const on = writingLogger({ debug: true });
  on.logger.log("debug", "quiet");
  expect(on.written).toHaveLength(1);
  expect(on.written[0]?.level).toBe("debug");
});

test("the level of each line reaches write", () => {
  const { logger, written } = writingLogger({ debug: true });
  for (const level of ["debug", "info", "warn", "error"] as const) logger.log(level, "each");
  expect(written.map((one) => one.level)).toEqual(["debug", "info", "warn", "error"]);
});

test("time is off by default and ISO in UTC when it is on", () => {
  const off = writingLogger();
  off.logger.log("info", "no_time");
  expect(off.line()).not.toHaveProperty("time");

  const on = writingLogger({ time: true });
  on.logger.log("info", "with_time");
  expect(String(on.line()["time"])).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test("two loggers with different hide lists do not change each other", () => {
  const one = writingLogger({ hide: ["invoiceId"] });
  const other = writingLogger({ hide: ["customerRef"] });

  one.logger.log("info", "tried", { invoiceId: "inv_1", customerRef: "cus_1" });
  other.logger.log("info", "tried", { invoiceId: "inv_1", customerRef: "cus_1" });

  expect(one.line()).toMatchObject({ invoiceId: "[redacted]", customerRef: "cus_1" });
  expect(other.line()).toMatchObject({ invoiceId: "inv_1", customerRef: "[redacted]" });
});

test("hide adds names and never takes one away", () => {
  const { logger, line } = writingLogger({ hide: ["invoiceId"] });
  logger.log("info", "tried", { invoiceId: "inv_1", password: "S1" });
  expect(line()).toMatchObject({ invoiceId: "[redacted]", password: "[redacted]" });
});

test("a line above 32 KB keeps only what says what it was", () => {
  const { logger, line, text } = writingLogger();
  logger.with({ requestId: "req_1" }).log("info", "huge", {
    body: "a".repeat(5000),
    more: Array.from({ length: 40 }, () => "b".repeat(4000)),
  });

  expect(() => JSON.parse(text())).not.toThrow();
  expect(line()).toEqual({
    level: "info",
    event: "huge",
    requestId: "req_1",
    truncated: true,
  });
  // 165 KB of text through the patterns that hide what is sensitive, twice over: a little
  // over two seconds here and nearer six on a runner under load, against the five a test
  // is given. It passed, and it was going to start failing now and then — which is worse
  // than failing always, because a job that fails sometimes gets re-run instead of read.
}, 60_000);

test("log never throws, and says when it could not write the line", () => {
  const { logger, line } = writingLogger();
  const hostile = {
    toString(): string {
      throw new Error("not even a name");
    },
  };
  expect(() => logger.log("info", hostile as unknown as string, { a: 1 })).not.toThrow();
  expect(line()["logFailed"]).toBe(true);
  expect(line()["level"]).toBe("info");
});

test("log never throws when write itself throws", () => {
  const logger = createLogger({
    write: () => {
      throw new Error("the sink is gone");
    },
  });
  expect(() => logger.log("info", "lost")).not.toThrow();
});

test("the package writes the same by its name", () => {
  const written: string[] = [];
  built({ write: (_level, line) => written.push(line) }).log("info", "named", { password: "S1" });
  expect(written[0]).toContain("[redacted]");
  expect(written[0]).not.toContain("S1");
});

test("the plain values that have no shape of their own are written as they are", () => {
  const { logger, line } = writingLogger();
  logger.log("info", "plain", {
    nothing: null,
    missing: undefined,
    marked: Symbol("a mark"),
    yes: true,
    count: 0,
    broken: new Date("not a date"),
  });
  const written = line();
  expect(written["nothing"]).toBeNull();
  expect(written).not.toHaveProperty("missing");
  expect(written["marked"]).toBe("Symbol(a mark)");
  expect(written["yes"]).toBe(true);
  expect(written["count"]).toBe(0);
  expect(written["broken"]).toBe("[unreadable]");
});

test("an error with no stack, and one that refuses to be read, are still written", () => {
  const { logger, line } = writingLogger();
  const bare = new Error("no stack here");
  delete (bare as { stack?: string }).stack;
  const hostile = new Error("a stack that bites");
  Object.defineProperty(hostile, "stack", {
    get: () => {
      throw new Error("no reading here");
    },
  });

  logger.log("error", "two", { bare, hostile });

  const written = line();
  expect(written["bare"]).toEqual({ name: "Error", message: "no stack here" });
  // A stack that cannot be read says so, instead of going quiet.
  expect(written["hostile"]).toEqual({
    name: "Error",
    message: "a stack that bites",
    stack: "[unreadable]",
  });
});

test("without write, a line goes to the console of its level", () => {
  const levels = ["debug", "info", "warn", "error"] as const;
  const spies = levels.map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
  try {
    const logger = createLogger({ debug: true });
    for (const level of levels) logger.log(level, "to_the_console", { password: "S1" });
    for (const [at, spy] of spies.entries()) {
      expect(spy, levels[at]).toHaveBeenCalledTimes(1);
      const line = String(spy.mock.calls[0]?.[0]);
      expect(line).toContain('"event":"to_the_console"');
      expect(line).not.toContain("S1");
    }
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

test("createLogger with no options at all still writes, and debug stays quiet", () => {
  const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
  const debug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
  try {
    const logger = createLogger();
    logger.log("debug", "quiet");
    logger.log("info", "loud");
    expect(debug).not.toHaveBeenCalled();
    expect(String(info.mock.calls[0]?.[0])).toContain('"event":"loud"');
  } finally {
    info.mockRestore();
    debug.mockRestore();
  }
});
