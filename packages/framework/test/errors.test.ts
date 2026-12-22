import { expect, test } from "vitest";
// By name, so that `exports` of the package is proved. It reads `dist/`.
import { AppError, isAppError } from "@middag-io/framework";
// From the source, so that what the coverage counts is what the tests run.
import { AppError as Source, isAppError as isSource } from "../src/errors.js";

const MARK = Symbol.for("@middag-io/framework/AppError");

function anError(): InstanceType<typeof Source> {
  return new Source({
    kind: "dependency_failed",
    code: "provider_failed",
    message: "The provider did not answer",
    cause: new Error("SECRET-1"),
  });
}

test("the cause goes to the log and never to the answer", () => {
  // The raw answer of another system is the cause that matters: a plain value, which JSON
  // writes whole, unlike an `Error`, which writes as `{}` even when nobody hid anything.
  const causes: unknown[] = [
    new Error("SECRET-1"),
    { status: 500, body: "SECRET-1", headers: { authorization: "Bearer SECRET-1" } },
    "SECRET-1",
    ["SECRET-1"],
  ];
  for (const cause of causes) {
    const error = new Source({
      kind: "dependency_failed",
      code: "provider_failed",
      message: "The provider did not answer",
      cause,
    });
    expect(JSON.stringify(error)).not.toContain("SECRET-1");
    expect(JSON.stringify({ error })).not.toContain("SECRET-1");
    expect(JSON.stringify([error])).not.toContain("SECRET-1");
    expect(String(error)).not.toContain("SECRET-1");
    expect(`${error}`).not.toContain("SECRET-1");
    // It is still there for the log.
    expect(error.cause).toBe(cause);
  }
});

test("the stack never leaves by toJSON", () => {
  const written = JSON.stringify(anError());
  expect(written).not.toContain("stack");
  expect(written).not.toContain("cause");
  expect(written).not.toContain("errors.test.ts");
});

test("toJSON gives only what may be shown", () => {
  const error = new Source({
    kind: "invalid",
    code: "validation_error",
    message: "The input is not valid",
    fields: ["contact.email"],
    retryAfterSeconds: 30,
    cause: new Error("SECRET-1"),
  });
  expect(error.toJSON()).toEqual({
    kind: "invalid",
    code: "validation_error",
    message: "The input is not valid",
    fields: ["contact.email"],
    retryAfterSeconds: 30,
  });
});

test("the error is an Error and says its name", () => {
  const error = anError();
  expect(error).toBeInstanceOf(Error);
  expect(error.name).toBe("AppError");
  expect(String(error)).toBe("AppError: The provider did not answer");
  expect(error.kind).toBe("dependency_failed");
  expect(error.code).toBe("provider_failed");
});

test("the mark crosses two copies of the module", async () => {
  const copy =
    (await import("../src/errors.ts?copy")) as unknown as typeof import("../src/errors.js");
  expect(copy.AppError).not.toBe(Source);

  const fromCopy = new copy.AppError({ kind: "internal", code: "boom", message: "Boom" });
  const fromSource = new Source({ kind: "internal", code: "boom", message: "Boom" });

  expect(fromCopy).not.toBeInstanceOf(Source);
  expect(fromSource).not.toBeInstanceOf(copy.AppError);
  expect(isSource(fromCopy)).toBe(true);
  expect(copy.isAppError(fromSource)).toBe(true);
  // The built package is a third copy, and answers the same.
  expect(isAppError(fromCopy)).toBe(true);
  expect(isSource(new AppError({ kind: "internal", code: "boom", message: "Boom" }))).toBe(true);
});

test("isAppError answers false for what is not ours", () => {
  expect(isSource(null)).toBe(false);
  expect(isSource(undefined)).toBe(false);
  expect(isSource("provider_failed")).toBe(false);
  expect(isSource(42)).toBe(false);
  expect(isSource(new Error("a common error"))).toBe(false);
  expect(isSource({})).toBe(false);
  expect(isSource({ kind: "internal", code: "forged" })).toBe(false);
  // The mark alone is not enough: it fails closed.
  expect(isSource({ [MARK]: true })).toBe(false);
  expect(isSource({ [MARK]: true, kind: "internal" })).toBe(false);
  expect(isSource({ [MARK]: true, code: 7, kind: "internal" })).toBe(false);
});

test("fields and retryAfterSeconds come back as they were given", () => {
  const error = new Source({
    kind: "invalid",
    code: "validation_error",
    message: "The input is not valid",
    fields: ["contact.email", "items.0.quantity"],
    retryAfterSeconds: 30,
  });
  expect(error.fields).toEqual(["contact.email", "items.0.quantity"]);
  expect(error.retryAfterSeconds).toBe(30);
});

test("fields and retryAfterSeconds are absent when they were not given", () => {
  const error = anError();
  expect("fields" in error).toBe(false);
  expect("retryAfterSeconds" in error).toBe(false);
  expect(error.fields).toBeUndefined();
  expect(error.retryAfterSeconds).toBeUndefined();
  expect(Object.keys(error.toJSON())).toEqual(["kind", "code", "message"]);
});

test("fields cannot be changed through the error", () => {
  const given = ["contact.email"];
  const error = new Source({
    kind: "invalid",
    code: "validation_error",
    message: "The input is not valid",
    fields: given,
  });
  given.push("contact.phone");
  expect(error.fields).toEqual(["contact.email"]);
  expect(() => (error.fields as string[]).push("contact.phone")).toThrow(TypeError);
});

test("a code that is not snake_case is refused", () => {
  const refused = ["Code", "two words", "two-words", "", "_x", "x_", "x__y", "1x", "x.y", "x/y"];
  for (const code of refused) {
    expect(() => new Source({ kind: "invalid", code, message: "No" })).toThrow(TypeError);
  }
});

test("a code in snake_case is taken", () => {
  for (const code of ["ok", "not_found", "a1_b2", "outcome_unknown", "x1"]) {
    expect(new Source({ kind: "invalid", code, message: "Yes" }).code).toBe(code);
  }
});

test("a retryAfterSeconds that is not a count of seconds is refused", () => {
  for (const retryAfterSeconds of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(
      () =>
        new Source({ kind: "rate_limited", code: "too_many", message: "No", retryAfterSeconds }),
    ).toThrow(TypeError);
  }
  expect(
    new Source({ kind: "rate_limited", code: "too_many", message: "No", retryAfterSeconds: 0 })
      .retryAfterSeconds,
  ).toBe(0);
});

test("fields that are not paths are refused", () => {
  expect(
    () =>
      new Source({
        kind: "invalid",
        code: "validation_error",
        message: "No",
        fields: ["contact.email", 7 as unknown as string],
      }),
  ).toThrow(TypeError);
});

test("a structured clone of an error carries no cause", () => {
  // `JSON.stringify` is not the only way out of a process. On Workers, `postMessage` and
  // the RPC of a Durable Object go through the structured clone, which reads the cause of
  // an error whatever its enumerability, and `toJSON` never runs.
  const error = new Source({
    kind: "dependency_failed",
    code: "provider_failed",
    message: "The provider did not answer",
    fields: ["contact.email"],
    retryAfterSeconds: 30,
    cause: { body: "SECRET-1", headers: { authorization: "Bearer SECRET-1" } },
  });

  const clone = structuredClone(error);

  expect(shownWhole(clone)).not.toContain("SECRET-1");
  expect(clone.cause).toBeUndefined();
  // What the clone does carry: the message, which is safe to show, and the stack, which
  // no runtime lets us hold back. Everything else is dropped by the clone itself.
  expect(clone.message).toBe("The provider did not answer");
  // What else a clone keeps is of the runtime: Node.js drops the other own properties and
  // the Workers runtime keeps them. Either way they are the fields `toJSON` shows, and the
  // line above is the one that matters.
  const kept = (clone as unknown as { code?: unknown }).code;
  expect(kept === undefined || kept === "provider_failed").toBe(true);
});

test("the cause is still there for the log", () => {
  const cause = new Error("SECRET-1");
  const error = new Source({ kind: "internal", code: "boom", message: "Boom", cause });
  expect(error.cause).toBe(cause);
  // And it is not an own property, which is what keeps it out of a clone.
  expect(Object.getOwnPropertyNames(error)).not.toContain("cause");
});

/** Everything a cloned error could be read through, as one text. */
function shownWhole(value: unknown): string {
  const error = value as { message?: string; stack?: string; cause?: unknown };
  return [
    JSON.stringify(value) ?? "",
    String(value),
    error.message ?? "",
    error.stack ?? "",
    JSON.stringify(error.cause) ?? "",
    JSON.stringify(Object.entries(value as object)),
  ].join(" | ");
}
