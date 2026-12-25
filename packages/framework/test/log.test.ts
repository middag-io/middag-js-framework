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

test("the log reads a limited part of a long text, and leaves no half of a value behind", () => {
  const values = {
    email: "someone.with.a.long.name@example.com",
    jwt: PATTERNS["jwt"] as string,
    address: "postgres://root:hunter2hunter2@localhost/app",
    quoted: `postgres://root:hun"ter2<hunter2@localhost/app`,
    named: "password=hunter2hunter2",
    phone: "+55 11 91234-5678",
    cpf: "123.456.789-09",
  };
  // What is hidden makes the text shorter, so what is at the end of the part that is read
  // comes into the part that is written.
  const many = `password=${"x".repeat(700)} `.repeat(11);
  for (const [name, value] of Object.entries(values)) {
    for (let shown = 1; shown < value.length; shown++) {
      const { logger, line } = writingLogger();
      const before = `${many}${"-".repeat(8192 - many.length - shown - 1)} `;
      logger.log("info", "long", { note: `${before}${value} and ${"more ".repeat(9000)}` });
      const note = String(line()["note"]);
      expect(note.length, name).toBeLessThanOrEqual(4096);
      // Nothing of the value but the kind of its address, which says nothing.
      expect(note, `${name}, ${shown} characters of it`).toMatch(/- (postgres)?\[redacted\]$/);
    }
  }
});

test("a long JSON with no space keeps what comes before the limit", () => {
  const { logger, line } = writingLogger();
  logger.log("info", "long", { note: JSON.stringify(Array(3000).fill({ id: "one" })) });
  expect(line()["note"]).toHaveLength(4096);
  expect(String(line()["note"])).toMatch(/^\[\{"id":"one"\},/);
});

test("a long text costs a limited time, whatever it is made of", () => {
  const { logger, written, text } = writingLogger();
  const long = (piece: string): string => piece.repeat(Math.ceil(200_000 / piece.length));
  const started = Date.now();
  for (const piece of [
    "a",
    "1",
    "://a:",
    "://",
    "eyJ",
    "token",
    "a@",
    "+1",
    '"',
    "\\",
    "token=[",
  ]) {
    logger.log("info", "long", { note: long(piece), error: new Error(long(piece)) });
    logger.log("info", "long", { [long(piece)]: 1 });
    logger.log("info", long(piece));
  }
  // And the sum of many: it is a line that is too long, and says only what it was.
  const each = Array.from({ length: 300 }, () => long("a "));
  logger.with({ requestId: "req_1" }).log("info", "many", { each });
  expect(JSON.parse(text())).toEqual({
    level: "info",
    event: "many",
    requestId: "req_1",
    truncated: true,
  });
  expect(written).toHaveLength(34);
  expect(Date.now() - started).toBeLessThan(20_000);
}, 60_000);

test("many texts that hide almost everything are still a line that is too long", () => {
  const { logger, line } = writingLogger();
  const hidden = `password=${"x".repeat(8000)}`;
  logger.log("info", "few", { each: Array.from({ length: 8 }, () => hidden) });
  expect(line()["each"]).toEqual(Array.from({ length: 8 }, () => "password=[redacted]"));
  logger.log("info", "many", { each: Array.from({ length: 9 }, () => hidden) });
  expect(line()).toEqual({ level: "info", event: "many", truncated: true });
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

test("who enters an address is hidden, whatever the server is called", () => {
  const written = (note: string): unknown => {
    const { logger, line } = writingLogger();
    logger.log("info", "tried", { note });
    return line()["note"];
  };
  for (const server of ["db.example/app", "localhost/app", "localhost:5432", "[::1]:5432/app"]) {
    expect(written(`at postgres://root:hunter2@${server} now`)).toBe(
      `at postgres://[redacted]@${server} now`,
    );
  }
  expect(written("https://ghp_abc@git.example/one.git")).toBe(
    "https://[redacted]@git.example/one.git",
  );
  expect(written("redis://:hunter2@cache")).toBe("redis://[redacted]@cache");
  // Characters that had to be escaped and were not.
  for (const password of ["hun@ter2", "hun/ter2", "hun?ter2", "hun#ter2", "12x/hunter2"]) {
    expect(written(`mysql://root:${password}@localhost/app`), password).not.toContain("ter2");
  }
});

test("a name that is never written hides its value inside a text too", () => {
  const cases: Record<string, string> = {
    "failed: password=hunter2, retry": "failed: password=[redacted], retry",
    "PASSWORD: hunter2": "PASSWORD: [redacted]",
    "db_password = hunter2 at start": "db_password = [redacted] at start",
    "password => hunter2": "password => [redacted]",
    'password="two words" and more': 'password="[redacted]" and more',
    "password='two words' and more": "password='[redacted]' and more",
    '{"api_key":"k-1","n":2}': '{"api_key":"[redacted]","n":2}',
    '{"pwd":1234,"n":2}': '{"pwd":[redacted],"n":2}',
    '{"password":"a\\"b","n":2}': '{"password":"[redacted]","n":2}',
    '{\\"password\\":\\"two words\\",\\"n\\":2}': '{\\"password\\":\\"[redacted]\\",\\"n\\":2}',
    '{"token":["t-1","t-2"],"n":2}': '{"token":[redacted]',
    'token: {"a":{"b":1},"c":"s-1"} and\nthe next line': "token: [redacted]\nthe next line",
    "failed (password=hunter2) twice": "failed (password=[redacted]) twice",
    "Cookie: theme=dark; session=s-1; other=s-2\nHost: x": "Cookie: [redacted]\nHost: x",
    "Authorization: ApiKey s-1": "Authorization: [redacted]",
    "redis://cache:6379,password=s-1": "redis://cache:6379,password=[redacted]",
    "Server=tcp://db:1433;Password=s-1;": "Server=tcp://db:1433;Password=[redacted];",
    "http://a.example;cookie=s-1": "http://a.example;cookie=[redacted]",
    "token_exception=s-1": "token_exception=[redacted]",
    "password_error: s-1": "password_error: [redacted]",
    "Proxy-Authorization: Bearer s-1 more": "Proxy-Authorization: [redacted]",
    "password=hun,ter;2&x next": "password=[redacted] next",
    "password=hun\\ter2 next": "password=[redacted] next",
    "Authorization: Basic cm9vdDpodW50ZXIy": "Authorization: [redacted]",
    "client-secret=s-1": "client-secret=[redacted]",
    // Nothing was there to hide.
    'password="" was sent': 'password="" was sent',
  };
  for (const [note, wanted] of Object.entries(cases)) {
    const { logger, line } = writingLogger();
    logger.log("info", "tried", { note, error: new Error(note) });
    expect(line()["note"]).toBe(wanted);
    expect((line()["error"] as Record<string, unknown>)["message"]).toBe(wanted);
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
    named: "the password was changed, and the token is gone",
    port: "http://localhost:8080/@middag-io/framework",
    file: "at run (file:///srv/node_modules/@middag-io/framework/dist/log.js:10:5)",
    page: "https://example.com/@someone/posts",
    service: "https://email-service:8080/health answered",
    failure: "TokenExpiredError: the time is over",
    refusal: "AuthorizationError: not allowed to read /admin",
    server: "https://cookie-service:8443/health answered 200 in 12 ms",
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

test("an event that is not a name is not written, and the line says so", () => {
  const { logger, line, text } = writingLogger();
  for (const event of ["Not An Event", "order 42 of someone@example.com", "a-b", "", " a"]) {
    logger.log("info", event, { kept: 1 });
    expect(line()).toEqual({ level: "info", event: "invalid_event", eventInvalid: true, kept: 1 });
  }
  logger.log("info", ["one"] as unknown as string);
  expect(line()["event"]).toBe("invalid_event");
  expect(text()).not.toContain("one");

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
