/**
 * The frame the suites of this package are written in.
 *
 * It is small on purpose: what matters is that it is **published**, so the proof of
 * middag-io/middag-js-framework#27 runs the same expression as this repository, and that
 * the two answers it is easy to get wrong — "not answered here" and "nothing was looked
 * at" — are not read as passing.
 */
import { expect, test } from "vitest";
// From the source, so that what the coverage counts is what the tests run.
import { allHeld, checked, looking, notHere, whatFailed } from "../src/testing.js";
// And by name, so that the new entry of `exports` is proved and not assumed.
import * as published from "@middag-io/framework-sql/testing";
import * as entry from "@middag-io/framework-sql";

test("the entry answers by its name, and is the same thing", () => {
  // Both halves matter. Reached by name alone, the coverage of this file would read as
  // nought and nobody would know which of its lines is never run; from the source alone,
  // a name missing from `exports` would be found by whoever installed the package.
  expect(Object.keys(published).sort()).toEqual(
    [
      // The frame itself.
      "allHeld",
      "checked",
      "looking",
      "notHere",
      "whatFailed",
      // And the suites written in it, which are the reason the entry is published at all.
      "WITHOUT_CUSTOMER",
      "theFilterByCustomer",
      "withoutTheFilter",
    ].sort(),
  );
  expect(published.allHeld([published.checked("one", true, "it did")])).toBe(true);
  expect(allHeld([checked("one", true, "it did")])).toBe(true);
});

test("the package itself exports nothing of testing", () => {
  // The frame is reached by `@middag-io/framework-sql/testing` and never by the package,
  // exactly as the doubles of `@middag-io/framework` are.
  for (const name of ["allHeld", "checked", "looking", "notHere", "whatFailed"]) {
    expect(Object.keys(entry), `${name} leaked into the package`).not.toContain(name);
  }
});

test("something that could not be answered here is not something that held", () => {
  // The two self-checks of middag-io/middag-js-framework#27 cannot answer locally: there
  // is no query cache in the local runtime, and each context opens its own connection. A
  // green answer there would say the opposite of the truth.
  const said = notHere("the cache was on", "the local runtime has no query cache");
  expect(said.held).toBe(false);
  expect(said.says).toContain("not answered here");
  expect(said.says).toContain("no query cache");
  expect(allHeld([said])).toBe(false);
});

test("a run that looked at nothing did not pass", () => {
  // An empty list reads like a clean run in any summary. It is the shape a suite takes
  // when it was never reached — a route that threw before it started, a binding that was
  // not there — and that is the one case where "every case held" is vacuously true.
  expect(allHeld([])).toBe(false);
});

test("every case held is every case held", () => {
  expect(allHeld([checked("a", true, "ok"), checked("b", true, "ok")])).toBe(true);
  expect(allHeld([checked("a", true, "ok"), checked("b", false, "no")])).toBe(false);
});

test("what did not hold is said by name", () => {
  const seen = [
    checked("a", true, "ok"),
    checked("b", false, "the row was there"),
    notHere("c", "no cache"),
  ];
  expect(whatFailed(seen).map((one) => one.name)).toEqual(["b", "c"]);
  expect(whatFailed(seen)[0]?.says).toBe("the row was there");
});

test("a case that throws is one case failing, and not the suite ending", async () => {
  // The suites here talk to a database, which refuses, times out and goes away. A suite
  // that stopped at the first of those would leave the twenty after it unknown rather
  // than passing — which reads the same in a summary and is not the same at all.
  const seen = [
    await looking("first", async () => "it did"),
    await looking("second", async () => {
      throw new Error("the connection went away");
    }),
    await looking("third", async () => "it did too"),
  ];
  expect(seen.map((one) => one.held)).toEqual([true, false, true]);
  expect(seen[1]?.says).toBe("the connection went away");
});

test("what a case answers carries no cause, because a cause carries an address", async () => {
  // An address carries a password, and this answer is written down and shipped around:
  // it goes in a Worker's response, in a log and in a comment on an issue.
  const driver = new Error("permission denied for table invoice") as Error & {
    cause?: unknown;
  };
  driver.cause = { connectionString: "postgres://app:the-password@db.example:5432/one" };
  const said = await looking("a write", async () => {
    throw driver;
  });
  expect(said.says).toBe("permission denied for table invoice");
  expect(JSON.stringify(said)).not.toContain("the-password");
});

test("something that is not an error at all is still one case failing", async () => {
  const said = await looking("a thrown string", async () => {
    throw "a driver can reject with anything";
  });
  expect(said.held).toBe(false);
  expect(said.says).toBe("a driver can reject with anything");
});
