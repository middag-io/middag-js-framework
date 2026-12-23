import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
// @ts-expect-error -- the script is JavaScript and has no types of its own.
import { compareEntry, notOnTheRegistry } from "../scripts/check-contracts.mjs";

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
  // Reached by holding a generic type at a probe type of the check's own.
  { name: "a-generic-type", who: "who implements it", about: "Holder" },
  // Reached by `typeof`, which keeps the parameters of a generic function.
  { name: "a-generic-function", who: "who calls it", about: "make" },
  // Reached by taking the brand off both sides and comparing the brands apart.
  { name: "a-brand-added", who: "who implements it", about: "Route" },
  { name: "a-brand-removed", who: "who uses it", about: "Route" },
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
  "a generic type is held at a probe, and a generic function compared as it is",
  () => {
    // Both were on the list of what could not be compared, and neither had to be. A type
    // that takes parameters is held at a probe type of the check's own; a function keeps
    // its parameters through `typeof`, and two generic signatures are compared without
    // losing what is inside them — measured, after a first reading that said otherwise on
    // a fixture whose parameter was never used.
    expect(compare("a-generic-type").unreadable).toEqual([]);
    expect(compare("a-generic-function").unreadable).toEqual([]);
  },
  SLOW,
);

test(
  "a parameter with a constraint is the one shape still out of reach",
  () => {
    // The constraint names a type this check file cannot name, and inventing a value for
    // it would compare a type nobody has. It is said by name, which is the whole point.
    const result = compare("a-constrained-parameter");
    expect(result.unreadable.map((one) => one.name)).toEqual(["Boxed"]);
    expect(result.unreadable[0]?.why).toContain("constraint");
    expect(result.findings).toEqual([]);
  },
  SLOW,
);

test(
  "the brand of a type is compared apart from its shape",
  () => {
    // Taking the brand off is what lets the rest of a nominal type be compared at all. It
    // would also hide a brand coming or going, which is a contract of its own: gaining one
    // takes away everybody's ability to write one by hand. So the brands are compared on
    // their own, in both directions.
    expect(compare("a-brand-added").findings[0]?.said).toContain("nobody else can make one");
    expect(compare("a-brand-removed").findings[0]?.said).toContain("impossible to write by hand");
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
    "a-constrained-parameter",
  ].sort();
  expect(folders).toEqual(known);
});

/**
 * A package nobody published breaks nobody, and a registry nobody could read breaks the
 * guard. The two arrive at the same place — `npm view` failed — and only the answer of npm
 * itself tells them apart.
 */
const NOT_A_MISSING_PACKAGE: { why: string; stdout: string }[] = [
  { why: "the name could not be resolved", stdout: '{"error":{"code":"ENOTFOUND"}}' },
  { why: "the token expired", stdout: '{"error":{"code":"E401"}}' },
  { why: "the registry answered with a server error", stdout: '{"error":{"code":"E500"}}' },
  { why: "npm died before it wrote anything", stdout: "" },
  { why: "what came back is not JSON", stdout: "npm error code E404\n" },
  { why: "it is JSON, and says nothing of an error", stdout: '{"version":"1.0.0"}' },
  { why: "the error has no code", stdout: '{"error":{"summary":"Not Found"}}' },
];

test("only E404 means the registry has no such package", () => {
  expect(notOnTheRegistry({ stdout: '{"error":{"code":"E404"}}' })).toBe(true);
});

test.each(NOT_A_MISSING_PACKAGE)(
  "a registry that was not read is not an empty one: $why",
  ({ stdout }) => {
    // Each of these would turn green under a check that read "npm view failed" as "nothing
    // is published". That is the whole point of the pair: a comparison that falls back when
    // the far side is unreachable says yes for the one reason nobody looks at.
    expect(notOnTheRegistry({ stdout })).toBe(false);
  },
);
