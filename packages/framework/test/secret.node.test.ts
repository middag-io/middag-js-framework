// Node.js only: the inspection of Node.js is where a value badly kept shows itself, and the
// Workers runtime has no `node:util`.
import { format, inspect } from "node:util";
import { expect, test } from "vitest";
import { secret } from "../src/secret.js";

test("a secret does not appear in the inspection of Node.js", () => {
  const value = secret("S1");
  const probes: Record<string, string> = {
    plain: inspect(value),
    showHidden: inspect(value, { showHidden: true, depth: null }),
    // Without the custom inspection, which is what shows how the value is really kept.
    raw: inspect(value, { customInspect: false, showHidden: true, depth: null }),
    "raw, with the getters": inspect(value, {
      customInspect: false,
      showHidden: true,
      getters: true,
      depth: null,
    }),
    "inside an object": inspect(
      { database: { password: value } },
      { customInspect: false, showHidden: true, depth: null },
    ),
    "inside a list": inspect([value], { showHidden: true, customInspect: false }),
    "inside a map": inspect(new Map([["password", value]]), {
      showHidden: true,
      customInspect: false,
    }),
    "%s": format("%s", value),
    "%o": format("%o", value),
    "%O": format("%O", value),
    "%j": format("%j", value),
    "%d": format("%d", value),
    "the prototype": inspect(Object.getPrototypeOf(value), { showHidden: true, depth: null }),
  };
  for (const [name, written] of Object.entries(probes)) {
    expect(written, `it leaked by ${name}`).not.toContain("S1");
  }
});

test("the inspection of Node.js says it is redacted, and not the shape of the class", () => {
  const value = secret("S1");
  // Without this, a secret shows as `Kept {}`: nothing leaks, but the log does not say that a
  // secret is what is there. The custom inspection is what makes it say so.
  expect(inspect(value)).toBe("[redacted]");
  expect(inspect({ database: { password: value } })).toBe("{ database: { password: [redacted] } }");
  expect(inspect([value, value])).toBe("[ [redacted], [redacted] ]");
  expect(format("%s", value)).toBe("[redacted]");
});
