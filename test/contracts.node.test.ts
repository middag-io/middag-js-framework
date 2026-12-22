import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
// @ts-expect-error -- the script is JavaScript and has no types of its own.
import { compareEntry } from "../scripts/check-contracts.mjs";

type Result = {
  findings: { name: string; who: string; said: string }[];
  removed: string[];
  unreadable: { name: string; why: string }[];
};

const FIXTURES = resolve(import.meta.dirname, "fixtures", "contracts");

/**
 * Each case builds two TypeScript programs, and the one that compares a case with the
 * step and without it builds six. That is slower than the five seconds a test is given by
 * default, on a runner more than on a laptop.
 */
const SLOW = 60_000;

/** The lists that `contracts/values.json` says may grow, for the cases that use one. */
const GROWS = new Set(["ErrorKind"]);

function compare(name: string, options: { asMethods?: boolean } = {}): Result {
  return compareEntry({
    old: join(FIXTURES, name, "old"),
    new: join(FIXTURES, name, "new"),
    where: `case-${name}`,
    grows: GROWS,
    ...options,
  }) as Result;
}

/** What each pair in `test/fixtures/contracts` is there to say. */
const FOUND: { name: string; who: string; about: string }[] = [
  { name: "method-removed", who: "who uses it", about: "Store" },
  { name: "required-field-added", who: "who implements it", about: "Options" },
  { name: "required-method-added", who: "who implements it", about: "Store" },
  { name: "parameter-turns-required", who: "who uses it", about: "Store" },
  { name: "parameter-accepts-less", who: "who uses it", about: "Store" },
  { name: "parameter-accepts-more", who: "who implements it", about: "Store" },
  { name: "answer-may-be-null", who: "who uses it", about: "Store" },
  { name: "new-value-in-answer", who: "who uses it", about: "Store" },
  { name: "list-loses-a-value", who: "who implements it", about: "ErrorKind" },
];

const QUIET = ["optional-field-added", "comment-changed", "nothing-changed", "list-gains-a-value"];

/** One assertion, so that the test that follows can watch it fail. */
function expectFound(result: Result, one: { who: string; about: string }): void {
  expect(result.findings.length).toBeGreaterThan(0);
  expect(result.findings.map((finding) => `${finding.name}/${finding.who}`)).toContain(
    `${one.about}/${one.who}`,
  );
}

test.each(FOUND)(
  "a break is found: $name",
  (one) => {
    expectFound(compare(one.name), one);
  },
  SLOW,
);

test.each(QUIET)(
  "nothing is reported: %s",
  (name) => {
    const result = compare(name);
    expect(result.findings).toEqual([]);
    expect(result.removed).toEqual([]);
  },
  SLOW,
);

test(
  "a type that is gone is a break of its own",
  () => {
    const result = compare("type-removed");
    expect(result.removed).toEqual(["Gone"]);
  },
  SLOW,
);

test(
  "a type with parameters of its own is listed by name, never passed over",
  () => {
    // The silence that matters: a type nobody compared has to be said out loud. `Plain`,
    // beside it, is compared, so the whole entry is not given up on either.
    const result = compare("a-generic-type");
    expect(result.unreadable.map((one) => one.name)).toEqual(["Holder"]);
    expect(result.unreadable[0]?.why).toContain("parameters of its own");
    expect(result.findings).toEqual([]);
  },
  SLOW,
);

test(
  "a function with parameters of its own is listed by name, not counted as checked",
  () => {
    // Measured on `createApplication` of this repository, and kept here as a pair: the same
    // narrowing of a parameter is found on a plain function and missed on a generic one,
    // because TypeScript relates two generic signatures by unifying their parameters. The
    // honest answer is the name on the list, not a check that reports nothing and looks like
    // a pass.
    const result = compare("a-generic-function");
    expect(result.unreadable.map((one) => one.name).sort()).toEqual(["Mod", "make"]);
    expect(result.findings.map((finding) => finding.name)).toEqual(["plain"]);
  },
  SLOW,
);

test("a comparator that found nothing would fail every one of the cases above", () => {
  // Each case asserts something was found, so a comparator that answers nothing has to
  // fail each one. Without this, a change that quietly stopped the comparison from
  // working would leave the suite green and say the contract holds.
  const nothing: Result = { findings: [], removed: [], unreadable: [] };
  for (const one of FOUND) {
    expect(() => {
      expectFound(nothing, one);
    }, one.name).toThrow();
  }
});

test(
  "without the step that turns methods into properties, the parameter cases are missed",
  () => {
    // TypeScript compares the parameters of a method in both directions on purpose, so a
    // method that accepts less still looks compatible. The step is what finds it, and this
    // is what keeps it from being taken out as if it were tidying.
    const parameters = FOUND.filter((one) => one.name.startsWith("parameter-"));
    expect(parameters).toHaveLength(3);
    for (const one of parameters) {
      expect(compare(one.name).findings.length, `${one.name}, with the step`).toBeGreaterThan(0);
      expect(compare(one.name, { asMethods: true }).findings, `${one.name}, without it`).toEqual(
        [],
      );
    }

    // And the step changes nothing for a case that is not about parameters, so this is not
    // a comparator that simply finds more of everything.
    expect(compare("method-removed", { asMethods: true }).findings.length).toBeGreaterThan(0);
  },
  SLOW,
);

test("every pair in the folder is a case this file knows", () => {
  // A fixture nobody runs is a case nobody checks.
  const folders = readdirSync(FIXTURES, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "base")
    .map((entry) => entry.name)
    .sort();
  const known = [
    ...FOUND.map((one) => one.name),
    ...QUIET,
    "type-removed",
    "a-generic-type",
    "a-generic-function",
  ].sort();
  expect(folders).toEqual(known);
});
