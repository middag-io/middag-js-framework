// Outside the package, by its name only: what middag-io/middag-js-framework#3 asks for in
// "Done when". It reads `dist/`, so it proves the build and the `exports` of the package.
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
