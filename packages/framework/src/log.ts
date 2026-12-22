/**
 * One log line is one JSON object, read by people and by the platform. It never throws, and
 * what is sensitive does not leave by it.
 *
 * [LogTape](https://logtape.org/) is inside, and nobody outside this file imports it, so that
 * it can change later. `configure()` of LogTape is never called, because that is one setting
 * for the whole process: `redactByField` is used directly, and two loggers with different
 * names do not change each other.
 *
 * Each line goes through four steps, in this order: the fields are copied to plain data, what
 * a name says is hidden, what a pattern says is hidden and the texts are cut, and the line is
 * written with `JSON.stringify`.
 */
import type { LogRecord, Sink } from "@logtape/logtape";
import { redactByField } from "@logtape/redaction";
import { isSecret } from "./secret.js";

/** What takes the place of anything hidden. */
const REDACTED = "[redacted]";

/** A text longer than this is cut. */
const MAX_TEXT = 4096;

/** A line longer than this keeps only what says what it was. */
const MAX_LINE = 32768;

/** How far down a chain of causes is written. */
const MAX_CAUSES = 5;

/** An event is a stable name, in `snake_case`. */
const EVENT = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

/** The names that are never written. A name that contains one of these is enough. */
const HIDDEN: readonly string[] = [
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

/**
 * What is hidden inside a text, wherever it is. None of these asks for a boundary before it,
 * so a value glued to another word is hidden too: it fails closed.
 */
const PATTERNS: readonly { readonly find: RegExp; readonly put: string }[] = [
  { find: /Bearer\s+[A-Za-z0-9._~+/=-]+/gi, put: REDACTED },
  { find: /eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, put: REDACTED },
  { find: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, put: REDACTED },
  { find: /\d{3}\.\d{3}\.\d{3}-\d{2}/g, put: REDACTED },
  { find: /\+\d[\d\s().-]{6,}\d/g, put: REDACTED },
  // Only in an address, so that a question mark in a sentence is left alone.
  { find: /([a-z][a-z0-9+.-]*:\/\/\S*?\?)\S*/gi, put: `$1${REDACTED}` },
];

/** The four levels of a line. */
export type LogLevel = "debug" | "info" | "warn" | "error";

/** Where an application writes what happened. */
export interface Logger {
  /** Writes one line. It never throws. */
  log(level: LogLevel, event: string, fields?: Record<string, unknown>): void;
  /** A logger that adds these fields to every line, and wins over a field of the same name. */
  with(fields: Record<string, unknown>): Logger;
}

/** Where a line goes when no `write` was given. */
const toConsole: Record<LogLevel, (line: string) => void> = {
  debug: (line) => console.debug(line),
  info: (line) => console.info(line),
  warn: (line) => console.warn(line),
  error: (line) => console.error(line),
};

/**
 * A name becomes a regular expression that ignores the case and anything that is not a letter
 * or a number, so that `apiKey`, `api_key` and `API-KEY` are the same name.
 */
function patternOfName(name: string): RegExp {
  return new RegExp([...name].join("[^a-z0-9]*"), "i");
}

/** Copies a value to plain data. Nothing here throws, whatever it is given. */
function plain(value: unknown, open: Set<object>, causes: number): unknown {
  if (value === null) return null;
  switch (typeof value) {
    case "string":
    case "number":
    case "boolean":
    case "undefined":
      return value;
    case "bigint":
      return String(value);
    case "function":
      return "[function]";
    case "symbol":
      return String(value);
    default:
      break;
  }

  const held = value as object;
  // A secret says what it is by its type, and never by its name or its shape.
  if (isSecret(held)) return REDACTED;
  if (open.has(held)) return "[circular]";

  open.add(held);
  try {
    if (held instanceof Date) return plainDate(held);
    if (Array.isArray(held)) return held.map((item: unknown) => plain(item, open, causes));
    if (held instanceof Error) return plainError(held, open, causes);
    return plainObject(held, open, causes);
  } finally {
    // Only what is above this value is a circle; the same object twice side by side is not.
    open.delete(held);
  }
}

function plainDate(date: Date): string {
  try {
    return date.toISOString();
  } catch {
    return "[unreadable]";
  }
}

/** An error is its name, its message, its code when it has one, its stack and its causes. */
function plainError(error: Error, open: Set<object>, causes: number): Record<string, unknown> {
  const written: Record<string, unknown> = {};
  written["name"] = read(() => String(error.name));
  written["message"] = read(() => String(error.message));
  const code = read(() => (error as { code?: unknown }).code);
  if (typeof code === "string" || typeof code === "number") written["code"] = code;
  const stack = read(() => error.stack);
  if (typeof stack === "string") written["stack"] = stack;
  const cause = read(() => (error as { cause?: unknown }).cause);
  // Everything else the error carries is left out: it was never meant for the log.
  if (cause !== undefined && causes < MAX_CAUSES) {
    written["cause"] = plain(cause, open, causes + 1);
  }
  return written;
}

function plainObject(held: object, open: Set<object>, causes: number): unknown {
  let names: string[];
  try {
    names = Object.keys(held);
  } catch {
    // A `Proxy` may refuse to say what it holds.
    return "[unreadable]";
  }
  const written: Record<string, unknown> = {};
  for (const name of names) {
    let item: unknown;
    try {
      item = (held as Record<string, unknown>)[name];
    } catch {
      written[name] = "[unreadable]";
      continue;
    }
    written[name] = plain(item, open, causes);
  }
  return written;
}

function read(get: () => unknown): unknown {
  try {
    return get();
  } catch {
    return "[unreadable]";
  }
}

/** Hides what a pattern says, and only then cuts, so that nothing is cut in half and let out. */
function cleanText(text: string): string {
  let cleaned = text;
  for (const { find, put } of PATTERNS) cleaned = cleaned.replace(find, put);
  return cleaned.length > MAX_TEXT ? cleaned.slice(0, MAX_TEXT) : cleaned;
}

/** The same, over what is already plain data. */
function clean(value: unknown): unknown {
  if (typeof value === "string") return cleanText(value);
  if (Array.isArray(value)) return value.map(clean);
  if (typeof value === "object" && value !== null) {
    const written: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(value)) written[name] = clean(item);
    return written;
  }
  return value;
}

/** What `createLogger` was asked for, with every answer already decided. */
type Settings = {
  debug: boolean;
  time: boolean;
  write: (level: LogLevel, line: string) => void;
  hide: (fields: Record<string, unknown>) => Record<string, unknown>;
};

/**
 * `redactByField` of LogTape wraps a sink. Here the sink is the end of the line: it keeps what
 * came out, and the function answers it. Each logger makes its own, so a `hide` list never
 * reaches another logger.
 */
function hiding(
  names: readonly string[],
): (fields: Record<string, unknown>) => Record<string, unknown> {
  let taken: Record<string, unknown> = {};
  const sink = redactByField(
    (record: LogRecord) => {
      taken = record.properties;
    },
    { fieldPatterns: names.map(patternOfName), action: () => REDACTED },
  ) as Sink;

  return (fields: Record<string, unknown>) => {
    sink({
      category: ["middag"],
      level: "info",
      message: [],
      rawMessage: "",
      timestamp: 0,
      properties: fields,
    });
    return taken;
  };
}

function lineOf(parts: Record<string, unknown>): string {
  return JSON.stringify(parts);
}

/**
 * A logger. Each call of `createLogger` answers one that owes nothing to the others, so two
 * with different `hide` lists do not change each other.
 */
export function createLogger(options?: {
  /** `debug` writes nothing unless this is true. */
  debug?: boolean;
  /** Adds `time`, in UTC. Off on Cloudflare, which already writes it. */
  time?: boolean;
  /** Adds names that are never written. It never takes one away. */
  hide?: readonly string[];
  /** Where a line goes. The console, by default. */
  write?: (level: LogLevel, line: string) => void;
}): Logger {
  const given = options ?? {};
  const settings: Settings = {
    debug: given.debug ?? false,
    time: given.time ?? false,
    write: given.write ?? ((level, line) => toConsole[level](line)),
    hide: hiding([...HIDDEN, ...(given.hide ?? [])]),
  };
  return loggerOf(settings, {});
}

function loggerOf(settings: Settings, carried: Record<string, unknown>): Logger {
  return {
    with: (fields: Record<string, unknown>): Logger =>
      loggerOf(settings, { ...carried, ...fields }),

    log: (level: LogLevel, event: string, fields?: Record<string, unknown>): void => {
      if (level === "debug" && !settings.debug) return;
      try {
        // This is also where an `event` that cannot even become a text stops.
        const named = EVENT.test(event);

        const body = { ...(fields ?? {}), ...carried };
        delete body["level"];
        delete body["event"];
        if (settings.time) delete body["time"];

        const written = plain(body, new Set(), 0) as Record<string, unknown>;
        const safe = clean(settings.hide(written)) as Record<string, unknown>;
        const head: Record<string, unknown> = { level, event };
        if (settings.time) head["time"] = new Date().toISOString();
        if (!named) head["eventInvalid"] = true;

        const line = lineOf({ ...head, ...safe });
        if (line.length <= MAX_LINE) {
          settings.write(level, line);
          return;
        }
        // Too long to keep: only what says what the line was.
        const only = plain(carried, new Set(), 0) as Record<string, unknown>;
        const kept = clean(settings.hide(only)) as Record<string, unknown>;
        settings.write(level, lineOf({ ...head, ...kept, truncated: true }));
      } catch {
        tell(settings, level, event);
      }
    },
  };
}

/** The last thing a logger can say. It never throws either. */
function tell(settings: Settings, level: LogLevel, event: unknown): void {
  try {
    const named = typeof event === "string" ? event : "unknown";
    settings.write(level, lineOf({ level, event: named, logFailed: true }));
  } catch {
    // There is nowhere left to say it.
  }
}
