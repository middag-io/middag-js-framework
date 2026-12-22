import { expect, test } from "vitest";
// By name, so that `exports` of the package is proved. It reads `dist/`.
import { VERSION } from "@middag-io/framework-hono";
// From the source, so that what the coverage counts is what the tests run.
import { VERSION as SOURCE_VERSION } from "../src/index.js";

test("the package answers by its name", () => {
  expect(VERSION).toBe("0.0.0");
  expect(SOURCE_VERSION).toBe(VERSION);
});
