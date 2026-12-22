import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { createLogger } from "@middag-io/framework";
import type { LogLevel } from "@middag-io/framework";
// The envelope is not an entry of `exports`: it is read from the source, because what is
// checked here is the JSON a client parses, not a type.
import { answered, refusedWith } from "../packages/framework-hono/src/envelope.js";
// @ts-expect-error -- the script is JavaScript and has no types of its own.
import { valuesOfTheCode } from "../scripts/contract-values.mjs";

type Written = {
  lists: Record<string, { grows: boolean; values: string[] }>;
  codes: string[];
  envelope: { answer: string[]; error: string[] };
  logFields: string[];
};

const root = resolve(import.meta.dirname, "..");
const written = JSON.parse(readFileSync(join(root, "contracts", "values.json"), "utf8")) as Written;
const read = valuesOfTheCode(root) as {
  lists: Record<string, string[] | undefined>;
  codes: string[];
  unreadable: { where: string; line: number; what: string }[];
};

test("every list of the file is the list of the code, value for value and in order", () => {
  // A value a `switch` is written against is a contract. Taking one away, or renaming it,
  // breaks a caller that no type would have warned.
  for (const [name, said] of Object.entries(written.lists)) {
    expect(read.lists[name], name).toEqual(said.values);
  }
  expect(Object.keys(read.lists).sort()).toEqual(Object.keys(written.lists).sort());
});

test("the lists that may grow are the four the design says may grow", () => {
  const grows = Object.entries(written.lists)
    .filter(([, said]) => said.grows)
    .map(([name]) => name)
    .sort();
  expect(grows).toEqual(["Effect.change", "ErrorKind", "Origin", "Outcome"]);
});

test("every error code of the code is in the file, and every one of the file is in the code", () => {
  expect(read.codes).toEqual(written.codes);
});

test("no error code is written in a shape this cannot read", () => {
  // A code the scanner passes over is a value with no guard at all, which is worse than
  // one it reads wrongly: nothing says a word. The places are named, never counted.
  expect(read.unreadable).toEqual([]);
});

test("the envelope answers with the fields the file says", () => {
  // Read from what the adapter builds, not from a type: this is the JSON a client parses.
  expect(Object.keys(answered({ id: 1 }))).toEqual(written.envelope.answer);
  const refused = refusedWith({
    code: "validation_error",
    message: "The input is not valid",
    requestId: "r-1",
    fields: ["name"],
  });
  expect(Object.keys(refused)).toEqual(written.envelope.answer);
  expect(Object.keys(refused.error)).toEqual(written.envelope.error);
});

test("a line of the log carries the names the file says, in every case that adds one", () => {
  // Also read from what is written, so that a name cannot drift from its line.
  const seen = new Set<string>();
  const keep =
    (lines: Record<string, unknown>[]) =>
    (_level: LogLevel, line: string): void => {
      lines.push(JSON.parse(line) as Record<string, unknown>);
    };

  const lines: Record<string, unknown>[] = [];
  const log = createLogger({ time: true, write: keep(lines) });
  log.log("info", "a_thing", { of: "ours" });
  log.log("info", "Not A Name");
  const many: Record<string, unknown> = {};
  for (let at = 0; at < 3000; at += 1) many[`field_${at}`] = "x".repeat(200);
  log.log("info", "a_long_line", many);

  // The line the logger writes about itself when writing the first one threw.
  const after: Record<string, unknown>[] = [];
  let first = true;
  const failing = createLogger({
    write: (level: LogLevel, line: string): void => {
      if (first) {
        first = false;
        throw new Error("the sink is gone");
      }
      keep(after)(level, line);
    },
  });
  failing.log("info", "a_thing");

  for (const line of [...lines, ...after]) for (const name of Object.keys(line)) seen.add(name);
  // The fields of the caller are the caller's; these are the ones the logger adds.
  const ours = [...seen].filter((name) => !name.startsWith("field_") && name !== "of");
  expect(ours.sort()).toEqual([...written.logFields].sort());
});
