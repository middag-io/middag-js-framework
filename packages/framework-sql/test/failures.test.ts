/**
 * What the project sees. No database is needed here: what is proved is the reading of an
 * error, and the cases that matter most are the ones a real database gives rarely.
 */
import { expect, test } from "vitest";
import { isAppError } from "@middag-io/framework";
import { failureOf } from "../src/failures.js";
import type { Around } from "../src/failures.js";

/** An error of the driver, as `pg` builds it. */
function fromDriver(sqlstate: string): Error & { code: string } {
  const error = new Error(
    'duplicate key value violates unique constraint "invoice_pkey" ' +
      "DETAIL: Key (customer_ref, id)=(school-a, inv-1) already exists.",
  ) as Error & { code: string };
  error.code = sqlstate;
  return error;
}

/** What a socket cut gives: an `Error`, and no SQLSTATE anywhere on it. */
function cutShort(): Error {
  return new Error("Connection terminated unexpectedly");
}

const working: Around = { when: "before_commit", overdue: false, connectionLost: false };

const BY_SQLSTATE: [string, string, string][] = [
  ["23505", "row_exists", "conflict"],
  ["23503", "row_reference", "conflict"],
  ["23502", "row_invalid", "invalid"],
  ["23514", "row_invalid", "invalid"],
  ["40001", "write_conflict", "conflict"],
  ["40P01", "write_conflict", "conflict"],
  ["42501", "database_permission_denied", "internal"],
];

test.each(BY_SQLSTATE)("%s is %s, a %s", (sqlstate, code, kind) => {
  const failure = failureOf(fromDriver(sqlstate), working);
  expect(isAppError(failure)).toBe(true);
  expect(failure.code).toBe(code);
  expect(failure.kind).toBe(kind);
});

test("a SQLSTATE nobody mapped is internal and says so by one code", () => {
  // Without this, an error the table does not know would have no code at all, and the
  // adapter would answer `internal_error` to something the database explained.
  const failure = failureOf(fromDriver("22003"), working);
  expect(failure.code).toBe("database_failed");
  expect(failure.kind).toBe("internal");
});

test("a query the database stopped is a timeout and not a failure", () => {
  expect(failureOf(fromDriver("57014"), working).code).toBe("database_timeout");
});

/**
 * The case the design turns on. A connection that went away means one thing before the
 * commit was sent and another after it, and the SQLSTATE is the same in both.
 */
const GOING_AWAY: [string, Around, string, string][] = [
  [
    "08006 before the commit, with time left",
    { when: "before_commit", overdue: false, connectionLost: false },
    "database_unavailable",
    "dependency_failed",
  ],
  [
    "08006 before the commit, with the time already gone",
    { when: "before_commit", overdue: true, connectionLost: false },
    "database_timeout",
    "dependency_failed",
  ],
  [
    "08006 after the commit was sent",
    { when: "commit_sent", overdue: false, connectionLost: false },
    "write_outcome_unknown",
    "outcome_unknown",
  ],
];

test.each(GOING_AWAY)("%s", (_why, around, code, kind) => {
  const failure = failureOf(fromDriver("08006"), around);
  expect(failure.code).toBe(code);
  expect(failure.kind).toBe(kind);
});

test.each(GOING_AWAY)(
  "the same, cut short with no SQLSTATE at all: %s",
  (_why, around, code, kind) => {
    // A socket destroyed without a frame gives an `Error` and no `code`. Reading only the
    // SQLSTATE would answer `internal` to all three, which is the one answer that tells a
    // project nothing: it cannot know whether to try again.
    const failure = failureOf(cutShort(), { ...around, connectionLost: true });
    expect(failure.code).toBe(code);
    expect(failure.kind).toBe(kind);
  },
);

test("25P04, which is what a direct connection gives where Hyperdrive gives 08006", () => {
  expect(failureOf(fromDriver("25P04"), { ...working, overdue: true }).code).toBe(
    "database_timeout",
  );
});

test("nothing of the database reaches the message", () => {
  // A driver error carries the row, the column and, in some of them, the address. An
  // address carries a password, and a message goes to places a `cause` does not.
  for (const [sqlstate] of BY_SQLSTATE) {
    const failure = failureOf(fromDriver(sqlstate), working);
    expect(failure.message).not.toContain("invoice_pkey");
    expect(failure.message).not.toContain("school-a");
    expect(failure.message).not.toContain("inv-1");
    expect(failure.message).not.toContain("DETAIL");
  }
});

test("the error of the driver is in the cause, and nowhere else", () => {
  const driver = fromDriver("23505");
  const failure = failureOf(driver, working);
  expect(failure.cause).toBe(driver);
});

test("an error that is not an object at all does not throw on the way out", () => {
  // A driver can reject with anything. Reading `code` off a string would be a failure
  // inside the failure, and the real one would be lost.
  expect(failureOf("something went wrong", working).code).toBe("database_failed");
  expect(failureOf(null, working).code).toBe("database_failed");
  expect(failureOf(undefined, { ...working, connectionLost: true }).code).toBe(
    "database_unavailable",
  );
});

test("a code that is not a string is not read as one", () => {
  const odd = new Error("odd") as Error & { code: unknown };
  odd.code = 23505;
  expect(failureOf(odd, working).code).toBe("database_failed");
});
