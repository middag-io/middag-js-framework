import { afterEach, expect, test, vi } from "vitest";
import { createApplication } from "../src/application.js";
import type { HealthCheck } from "../src/health.js";

type Status = "passed" | "failed" | "unknown";

afterEach(() => {
  vi.useRealTimers();
});

function says(name: string, status: Status): HealthCheck {
  return { name, run: async () => status };
}

function never(name: string): HealthCheck {
  return { name, run: async () => new Promise<Status>(() => undefined) };
}

async function healthOf(checks: readonly HealthCheck[]): Promise<{
  status: Status;
  checks: Readonly<Record<string, Status>>;
}> {
  const application = createApplication({ modules: [{ name: "one", health: checks }] });
  return application.health(new AbortController().signal);
}

test("with no check at all, the whole is passed", async () => {
  const empty = createApplication({ modules: [{ name: "one" }] });
  await expect(empty.health(new AbortController().signal)).resolves.toEqual({
    status: "passed",
    checks: {},
  });
});

test("the seven sets of passed, failed and unknown", async () => {
  const sets: { of: Status[]; whole: Status }[] = [
    { of: ["passed"], whole: "passed" },
    { of: ["failed"], whole: "failed" },
    { of: ["unknown"], whole: "unknown" },
    { of: ["passed", "failed"], whole: "failed" },
    { of: ["passed", "unknown"], whole: "unknown" },
    { of: ["failed", "unknown"], whole: "failed" },
    { of: ["passed", "failed", "unknown"], whole: "failed" },
  ];
  expect(sets).toHaveLength(7);

  for (const { of, whole } of sets) {
    const answer = await healthOf(of.map((status, at) => says(`check_${at}`, status)));
    expect(answer.status, of.join(" and ")).toBe(whole);
    expect(Object.values(answer.checks).sort()).toEqual([...of].sort());
  }
});

test("passed means every one passed, and not that none failed", async () => {
  // Two passed is the set an `every` written the wrong way round still gets right; this
  // is the one that tells them apart, together with the sets above.
  await expect(healthOf([says("a", "passed"), says("b", "passed")])).resolves.toMatchObject({
    status: "passed",
  });
  await expect(healthOf([says("a", "passed"), says("b", "unknown")])).resolves.toMatchObject({
    status: "unknown",
  });
});

test("each check answers under its own name", async () => {
  const answer = await healthOf([says("database", "passed"), says("mailer", "failed")]);
  expect(answer.checks).toEqual({ database: "passed", mailer: "failed" });
});

test("a check that throws is unknown, and does not take the others with it", async () => {
  const answer = await healthOf([
    { name: "angry", run: async () => Promise.reject(new Error("no")) },
    says("calm", "passed"),
  ]);
  expect(answer.checks).toEqual({ angry: "unknown", calm: "passed" });
  expect(answer.status).toBe("unknown");
});

test("a check that answers something else is unknown", async () => {
  const answer = await healthOf([
    { name: "odd", run: async () => "fine" as unknown as Status },
    says("calm", "passed"),
  ]);
  expect(answer.checks).toEqual({ odd: "unknown", calm: "passed" });
});

test("a check that never ends is unknown when the five seconds are up", async () => {
  vi.useFakeTimers();
  const answer = healthOf([never("stuck"), says("calm", "passed")]);

  // Without a limit, nothing below makes this promise settle, and the test times out.
  await vi.advanceTimersByTimeAsync(4999);
  let settled = false;
  void answer.then(() => (settled = true));
  await Promise.resolve();
  expect(settled, "it answered before the limit").toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  await expect(answer).resolves.toEqual({
    status: "unknown",
    checks: { stuck: "unknown", calm: "passed" },
  });
});

test("the limit tells the check to stop", async () => {
  vi.useFakeTimers();
  let told = false;
  const answer = healthOf([
    {
      name: "listening",
      run: (signal) =>
        new Promise<Status>(() => {
          signal.addEventListener("abort", () => (told = true));
        }),
    },
  ]);
  await vi.advanceTimersByTimeAsync(5000);
  await expect(answer).resolves.toMatchObject({ status: "unknown" });
  expect(told).toBe(true);
});

test("the checks run together, not one after the other", async () => {
  vi.useFakeTimers();
  const slow = (name: string): HealthCheck => ({
    name,
    run: () => new Promise<Status>((resolve) => setTimeout(() => resolve("passed"), 3000)),
  });
  const answer = healthOf([slow("a"), slow("b"), slow("c")]);
  // One after the other would need 9 seconds, and each would reach its limit first.
  await vi.advanceTimersByTimeAsync(3000);
  await expect(answer).resolves.toEqual({
    status: "passed",
    checks: { a: "passed", b: "passed", c: "passed" },
  });
});

test("the signal of who asked stops the checks", async () => {
  const control = new AbortController();
  const application = createApplication({
    modules: [{ name: "one", health: [never("stuck")] }],
  });
  const answer = application.health(control.signal);
  control.abort();
  await expect(answer).resolves.toEqual({ status: "unknown", checks: { stuck: "unknown" } });
});

test("the answer of health cannot be changed", async () => {
  const answer = await healthOf([says("database", "passed")]);
  expect(() => {
    (answer.checks as Record<string, Status>)["database"] = "failed";
  }).toThrow(TypeError);
});

test("a signal that is already stopped answers unknown without waiting", async () => {
  const application = createApplication({
    modules: [{ name: "one", health: [never("stuck")] }],
  });
  await expect(application.health(AbortSignal.abort())).resolves.toEqual({
    status: "unknown",
    checks: { stuck: "unknown" },
  });
});
