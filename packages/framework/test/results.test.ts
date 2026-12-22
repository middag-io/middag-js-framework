import { expect, test } from "vitest";
// By name, so that `exports` of the package is proved. It reads `dist/`.
import { done as builtDone } from "@middag-io/framework";
// From the source, so that what the coverage counts is what the tests run.
import { AppError } from "../src/errors.js";
import type { Effect, OperationResult } from "../src/errors.js";
import { done, failed, refused, unknown, withCleanup } from "../src/results.js";

const created: Effect = { target: "invoice:1", change: "created" };
const broke: Effect = { target: "mail:1", change: "failed" };
const collided: Effect = { target: "job:1", change: "collided" };

function anError(code = "provider_failed"): AppError {
  return new AppError({ kind: "dependency_failed", code, message: `Message of ${code}` });
}

test("done with no effect is done", () => {
  const result = done({ id: 1 });
  expect(result.outcome).toBe("done");
  expect(result.data).toEqual({ id: 1 });
  expect(result.effects).toEqual([]);
  expect(result.warnings).toEqual([]);
  expect(result.errors).toEqual([]);
  expect(builtDone({ id: 1 }).outcome).toBe("done");
});

test("done with effects that all happened is done", () => {
  const result = done({ id: 1 }, [created, { target: "cache:1", change: "unchanged" }]);
  expect(result.outcome).toBe("done");
  expect(result.effects).toHaveLength(2);
});

test("done with a failed effect is partly_done", () => {
  expect(done({ id: 1 }, [created, broke]).outcome).toBe("partly_done");
});

test("done with a collided effect is partly_done", () => {
  expect(done({ id: 1 }, [created, collided]).outcome).toBe("partly_done");
});

test("refused carries no data and the error of who was refused", () => {
  const result = refused(anError("forbidden_by_rule"));
  expect(result.outcome).toBe("refused");
  expect(result.data).toBeNull();
  expect(result.effects).toEqual([]);
  expect(result.errors).toEqual([
    { code: "forbidden_by_rule", message: "Message of forbidden_by_rule" },
  ]);
});

test("failed and unknown keep the effects they were given", () => {
  const failure = failed(anError(), [broke]);
  expect(failure.outcome).toBe("failed");
  expect(failure.data).toBeNull();
  expect(failure.effects).toEqual([broke]);

  const doubt = unknown(anError("outcome_unknown"), [created]);
  expect(doubt.outcome).toBe("unknown");
  expect(doubt.data).toBeNull();
  expect(doubt.effects).toEqual([created]);
  expect(doubt.errors[0]?.code).toBe("outcome_unknown");

  expect(failed(anError()).effects).toEqual([]);
  expect(unknown(anError()).effects).toEqual([]);
});

test("an error that is not ours becomes internal_error", () => {
  for (const result of [
    refused(new Error("SECRET-1")),
    failed("SECRET-1"),
    unknown({ message: "SECRET-1" }),
  ]) {
    expect(result.errors).toEqual([{ code: "internal_error", message: "Internal error" }]);
    expect(JSON.stringify(result)).not.toContain("SECRET-1");
  }
});

test("a result cannot be changed afterwards", () => {
  const result = done({ id: 1 }, [created]);
  expect(() => {
    (result as { outcome: string }).outcome = "failed";
  }).toThrow(TypeError);
  expect(() => (result.effects as Effect[]).push(broke)).toThrow(TypeError);
});

test("the effects given to done cannot be changed afterwards", () => {
  const given = [created];
  const result = done({ id: 1 }, given);
  given.push(broke);
  expect(result.effects).toEqual([created]);
  expect(result.outcome).toBe("done");
});

test("withCleanup: done and a cleanup that works stays done", async () => {
  let ran = false;
  const result = await withCleanup(done({ id: 1 }, [created]), () => {
    ran = true;
  });
  expect(ran).toBe(true);
  expect(result.outcome).toBe("done");
  expect(result.errors).toEqual([]);
  expect(result.data).toEqual({ id: 1 });
});

test("withCleanup: done and a cleanup that fails becomes partly_done", async () => {
  const result = await withCleanup(done({ id: 1 }, [created]), () => {
    throw anError("cleanup_failed");
  });
  expect(result.outcome).toBe("partly_done");
  expect(result.data).toEqual({ id: 1 });
  expect(result.errors).toEqual([{ code: "cleanup_failed", message: "Message of cleanup_failed" }]);
});

test("withCleanup: failed and a cleanup that works stays failed, with one error", async () => {
  const result = await withCleanup(failed(anError("write_failed")), async () => {});
  expect(result.outcome).toBe("failed");
  expect(result.errors).toEqual([{ code: "write_failed", message: "Message of write_failed" }]);
});

test("withCleanup: failed and a cleanup that fails keeps both errors, the main one first", async () => {
  const result = await withCleanup(failed(anError("write_failed"), [broke]), () =>
    Promise.reject(anError("cleanup_failed")),
  );
  expect(result.outcome).toBe("failed");
  expect(result.effects).toEqual([broke]);
  expect(result.errors).toEqual([
    { code: "write_failed", message: "Message of write_failed" },
    { code: "cleanup_failed", message: "Message of cleanup_failed" },
  ]);
});

test("withCleanup: a cleanup that fails with what is not ours says internal_error", async () => {
  const result = await withCleanup(unknown(anError("outcome_unknown")), () => {
    throw new Error("SECRET-1");
  });
  expect(result.outcome).toBe("unknown");
  expect(result.errors[1]).toEqual({ code: "internal_error", message: "Internal error" });
  expect(JSON.stringify(result)).not.toContain("SECRET-1");
});

test("withCleanup answers a result that cannot be changed either", async () => {
  const result: OperationResult<{ id: number }> = await withCleanup(done({ id: 1 }), () => {
    throw anError("cleanup_failed");
  });
  expect(() => (result.errors as { code: string; message: string }[]).pop()).toThrow(TypeError);
});

test("an effect of a result is a copy of the one that was given, and cannot be rewritten", () => {
  const given = { target: "invoice:7", change: "created" } as const;
  const result = done({ id: 7 }, [given]);
  const [effect] = result.effects;

  expect(effect).toEqual({ target: "invoice:7", change: "created" });
  expect(effect).not.toBe(given);
  expect(() => {
    (effect as { change: string }).change = "failed";
  }).toThrow(TypeError);
  expect(() => {
    (effect as { target: string }).target = "invoice:9";
  }).toThrow(TypeError);
});

test("what the caller does to its own effect afterwards never reaches the result", () => {
  const given = { target: "invoice:7", change: "created" } as { target: string; change: string };
  const result = done({ id: 7 }, [given as never]);

  given.change = "failed";
  given.target = "invoice:9";

  expect(result.effects[0]).toEqual({ target: "invoice:7", change: "created" });
});

test("an error and a warning of a result cannot be rewritten either", async () => {
  const refusal = refused(anError("too_late"));
  expect(() => {
    (refusal.errors[0] as { message: string }).message = "whatever the caller likes";
  }).toThrow(TypeError);

  const cleaned = await withCleanup(done({ id: 1 }), () => {
    throw anError("cleanup_failed");
  });
  expect(() => {
    (cleaned.errors[1] as { code: string }).code = "something_else";
  }).toThrow(TypeError);
});

test("withCleanup holds the effects of a result a project built by hand", async () => {
  const byHand = {
    outcome: "done",
    data: null,
    effects: [{ target: "invoice:7", change: "created" }],
    warnings: [{ code: "slow", message: "It took a while" }],
    errors: [],
  } as const;

  const result = await withCleanup(byHand as never, () => {
    throw anError("cleanup_failed");
  });

  expect(() => {
    (result.effects[0] as { target: string }).target = "invoice:9";
  }).toThrow(TypeError);
  expect(() => {
    (result.warnings[0] as { message: string }).message = "nothing of the sort";
  }).toThrow(TypeError);
});
