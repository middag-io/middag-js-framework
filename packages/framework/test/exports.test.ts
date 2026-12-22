import { expect, test } from "vitest";
// By name, so that `exports` of the package is proved. It reads `dist/`.
import { VERSION } from "@middag-io/framework";
import { VERSION as TESTING_VERSION } from "@middag-io/framework/testing";
// From the source, so that what the coverage counts is what the tests run.
import { VERSION as SOURCE_VERSION } from "../src/index.js";
import { VERSION as SOURCE_TESTING_VERSION } from "../src/testing.js";

test("the package answers by its name", () => {
  expect(VERSION).toBe("0.0.0");
  expect(SOURCE_VERSION).toBe(VERSION);
});

test("the testing entry answers by its name", () => {
  expect(TESTING_VERSION).toBe("0.0.0");
  expect(SOURCE_TESTING_VERSION).toBe(TESTING_VERSION);
});
