import { expect, test } from "vitest";
// By name, so that `exports` of the package is proved. It reads `dist/`.
import { isSecret as isBuilt, secret as built } from "@middag-io/framework";
// From the source, so that what the coverage counts is what the tests run.
import { isSecret, secret } from "../src/secret.js";

const MARK = Symbol.for("@middag-io/framework/Secret");

/** Everything a value may turn into, as one text, so that a leak anywhere is seen. */
function shown(value: unknown): string {
  let written: string;
  try {
    written = JSON.stringify(value) ?? "undefined";
  } catch {
    written = "(not JSON)";
  }
  return `${written} ${String(value)}`;
}

test("reveal is the only way to the value", () => {
  expect(secret("S1").reveal()).toBe("S1");
  expect(built("S1").reveal()).toBe("S1");
});

test("a secret does not become text", () => {
  const value = secret("S1");
  const probes: Record<string, () => unknown> = {
    String: () => String(value),
    template: () => `${value}`,
    concat: () => "" + value,
    join: () => [value].join(","),
    "list to text": () => String([value]),
    toString: () => value.toString(),
    toJSON: () => value.toJSON(),
    JSON: () => JSON.stringify(value),
    "JSON in an object": () => JSON.stringify({ database: { password: value } }),
    "JSON in a list": () => JSON.stringify([value]),
    entries: () => Object.entries(value),
    keys: () => Object.keys(value),
    values: () => Object.values(value),
    spread: () => ({ ...value }),
    assign: () => Object.assign({}, value),
    // These see what is not enumerable, which is where a value badly kept would show.
    ownNames: () => Object.getOwnPropertyNames(value),
    ownSymbols: () => Object.getOwnPropertySymbols(value).map(String),
    ownKeys: () => Reflect.ownKeys(value).map(String),
    descriptors: () => Object.getOwnPropertyDescriptors(value),
    "the prototype": () => Object.getOwnPropertyNames(Object.getPrototypeOf(value) as object),
  };
  for (const [name, run] of Object.entries(probes)) {
    expect(shown(run()), `it leaked by ${name}`).not.toContain("S1");
  }
  expect(Object.keys(value)).toEqual([]);
  expect(Object.getOwnPropertyNames(value)).toEqual([]);
});

test("a secret says it is redacted, and never throws for it", () => {
  const value = secret("S1");
  expect(String(value)).toBe("[redacted]");
  expect(`${value}`).toBe("[redacted]");
  expect(value.toString()).toBe("[redacted]");
  expect(value.toJSON()).toBe("[redacted]");
  expect(JSON.stringify(value)).toBe('"[redacted]"');
});

test("a secret asked for a primitive answers the same", () => {
  const value = secret("S1") as unknown as { [Symbol.toPrimitive](hint: string): unknown };
  for (const hint of ["string", "default", "number"]) {
    expect(shown(value[Symbol.toPrimitive](hint))).not.toContain("S1");
    expect(value[Symbol.toPrimitive](hint)).toBe("[redacted]");
  }
});

test("structuredClone of a secret carries no value", () => {
  let cloned: unknown;
  try {
    cloned = structuredClone(secret("S1"));
  } catch (error) {
    // The issue allows it to throw. What it may not do is carry the value.
    cloned = error;
  }
  expect(shown(cloned)).not.toContain("S1");
});

test("a secret kept inside what is written whole does not leak", () => {
  const config = { database: { password: secret("S1") }, tokens: [secret("S1")] };
  expect(JSON.stringify(config)).not.toContain("S1");
  expect(shown(structuredCloneOrError(config))).not.toContain("S1");
});

function structuredCloneOrError(value: unknown): unknown {
  try {
    return structuredClone(value);
  } catch (error) {
    return error;
  }
}

test("the mark crosses two copies of the module", async () => {
  const copy =
    (await import("../src/secret.ts?copy")) as unknown as typeof import("../src/secret.js");
  expect(copy.secret).not.toBe(secret);
  expect(isSecret(copy.secret("S1"))).toBe(true);
  expect(copy.isSecret(secret("S1"))).toBe(true);
  expect(isBuilt(secret("S1"))).toBe(true);
  expect(isSecret(built("S1"))).toBe(true);
});

test("isSecret answers false for what is not one", () => {
  expect(isSecret(null)).toBe(false);
  expect(isSecret(undefined)).toBe(false);
  expect(isSecret("S1")).toBe(false);
  expect(isSecret("[redacted]")).toBe(false);
  expect(isSecret(42)).toBe(false);
  expect(isSecret({})).toBe(false);
  // One that looks the part is still not one: it fails closed.
  expect(
    isSecret({ reveal: () => "S1", toString: () => "[redacted]", toJSON: () => "[redacted]" }),
  ).toBe(false);
  expect(isSecret({ [MARK]: true })).toBe(false);
  expect(isSecret({ [MARK]: true, reveal: "not a function" })).toBe(false);
});

test("a secret keeps the text it was given, whatever it is", () => {
  for (const value of ["", " ", "S1", "a\nb", '{"a":1}', "[redacted]"]) {
    expect(secret(value).reveal()).toBe(value);
  }
});

test("a secret is only made of a text", () => {
  for (const wrong of [undefined, null, 7, {}, ["S1"]]) {
    expect(() => secret(wrong as unknown as string)).toThrow(TypeError);
  }
});
