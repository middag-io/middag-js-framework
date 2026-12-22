// Outside the package, by its name only: what middag-io/middag-js-framework#3 asks for in
// "Done when". It reads `dist/`, so it proves the build and the `exports` of the package.
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { AppError, done, isAppError } from "@middag-io/framework";

test("a file outside the package builds an error and a result", () => {
  const error = new AppError({
    kind: "not_found",
    code: "invoice_not_found",
    message: "The invoice does not exist",
  });
  expect(isAppError(error)).toBe(true);
  expect(done({ id: 1 }).outcome).toBe("done");
});

test("the package does not depend on a schema library", async () => {
  const where = new URL("../packages/framework/package.json", import.meta.url);
  const manifest = JSON.parse(await readFile(where, "utf8")) as {
    dependencies?: Record<string, string>;
  };
  const dependencies = Object.keys(manifest.dependencies ?? {});
  expect(dependencies).not.toContain("zod");
  // The schema is of the application, from any library that follows Standard Schema. The
  // list is exact on purpose: a new dependency of the package is a decision, not a fix.
  expect(dependencies.sort()).toEqual([
    "@logtape/logtape",
    "@logtape/redaction",
    "@standard-schema/spec",
  ]);
});
