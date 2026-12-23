import { expect, test } from "vitest";
// By name, so that `exports` of the entry is proved. It reads `dist/`.
import { countingIds as builtIds } from "@middag-io/framework/testing";
import * as framework from "@middag-io/framework";
import { countingIds, fixedClock, memoryLogger } from "../src/testing.js";
import { secret } from "../src/secret.js";

test("a fixed clock does not move until it is told to", () => {
  const clock = fixedClock("2026-12-22T10:30:00.000Z");
  expect(clock.now().toISOString()).toBe("2026-12-22T10:30:00.000Z");
  expect(clock.now().toISOString()).toBe("2026-12-22T10:30:00.000Z");

  clock.advance(1500);
  expect(clock.now().toISOString()).toBe("2026-12-22T10:30:01.500Z");
  clock.advance(-500);
  expect(clock.now().toISOString()).toBe("2026-12-22T10:30:01.000Z");

  // Each answer is its own date, so who holds one cannot move the clock.
  const taken = clock.now();
  taken.setFullYear(1999);
  expect(clock.now().toISOString()).toBe("2026-12-22T10:30:01.000Z");
});

test("counting ids count from one, and each is its own", () => {
  const ids = countingIds();
  expect([ids.next(), ids.next(), ids.next()]).toEqual(["id-1", "id-2", "id-3"]);

  const named = countingIds("req");
  expect([named.next(), named.next()]).toEqual(["req-1", "req-2"]);
  // Two counters do not share a number.
  expect(ids.next()).toBe("id-4");
  expect(builtIds("x").next()).toBe("x-1");
});

test("a memory logger keeps the lines as objects", () => {
  const log = memoryLogger();
  log.log("info", "first", { invoiceId: "inv_1" });
  log.with({ requestId: "req_1" }).log("warn", "second");

  expect(log.lines).toEqual([
    { level: "info", event: "first", invoiceId: "inv_1" },
    { level: "warn", event: "second", requestId: "req_1" },
  ]);
});

test("a memory logger hides what the real one hides, because it is the real one", () => {
  const log = memoryLogger();
  log.log("info", "tried", {
    password: "S1",
    kept: secret("S1"),
    note: "write to someone@example.com",
    plain: "PLAIN-1",
  });

  const line = JSON.stringify(log.lines[0]);
  expect(line).not.toContain("S1");
  expect(line).not.toContain("someone@example.com");
  // And it does not hide what nobody asked to hide.
  expect(line).toContain("PLAIN-1");
});

test("the package exports nothing of testing", () => {
  const names = Object.keys(framework).sort();
  for (const double of ["fixedClock", "countingIds", "memoryLogger"]) {
    expect(names, `${double} leaked into the package`).not.toContain(double);
  }
  // The whole surface, so that a new name is a decision and not a slip.
  expect(names).toEqual([
    "AppError",
    "VERSION",
    "createApplication",
    "createContext",
    "createLogger",
    "defineEvent",
    "done",
    "endContext",
    "failed",
    "fromRecord",
    "isAppError",
    "isSecret",
    "loadConfig",
    "on",
    "onContextEnd",
    "refused",
    "secret",
    "unknown",
    "withCleanup",
  ]);
});
