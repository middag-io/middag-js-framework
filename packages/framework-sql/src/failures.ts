/**
 * What the project sees when the database refuses, falls over, or runs out of time.
 *
 * Two rules hold the whole file together.
 *
 * **Nothing of the database reaches a message.** Not the query, not its parameters, not the
 * address, not the text the driver wrote. A message here is a fixed sentence; the error of
 * the driver travels in `cause`, which goes to the log and never to the answer. A password
 * lives in an address and an address lives in a driver error, so a message built from one is
 * a password in a log somebody ships elsewhere.
 *
 * **What a lost connection means depends on when it was lost, and not on its code.** Before
 * `COMMIT` was sent, the transaction was undone and nothing was written. After `COMMIT` was
 * sent and with no answer, nobody knows. The same `08006` is a failure in the first case and
 * an unknown in the second, and a project that retries an unknown write pays twice.
 */
import { AppError } from "@middag-io/framework";
import type { ErrorKind } from "@middag-io/framework";

/** Where the transaction was when it went wrong. */
export type When = "before_commit" | "commit_sent";

/** What the caller knows that the error itself does not say. */
export interface Around {
  when: When;
  /** Our own clock had already passed `timeoutMs`. */
  overdue: boolean;
  /** The connection emitted `error`, or was found closed. */
  connectionLost: boolean;
}

/**
 * The SQLSTATE of the database, by what a project does about it.
 *
 * `code` is first in each row because `scripts/contract-values.mjs` reads a code where a
 * text is written down. A table is read; a code built at run time is not.
 */
const BY_SQLSTATE: Readonly<Record<string, { code: string; kind: ErrorKind; says: string }>> = {
  // A value that is already there. Unique indexes ignore row-level security, so this is
  // also what a row of another customer answers through the policy.
  "23505": { code: "row_exists", kind: "conflict", says: "A row with that value is already there" },
  // A row that points at one that is not there, or that something still points at.
  "23503": {
    code: "row_reference",
    kind: "conflict",
    says: "A row points at one that is not there, or is pointed at",
  },
  "23502": {
    code: "row_invalid",
    kind: "invalid",
    says: "The row does not hold what the table asks of it",
  },
  "23514": {
    code: "row_invalid",
    kind: "invalid",
    says: "The row does not hold what the table asks of it",
  },
  "23P01": {
    code: "row_invalid",
    kind: "invalid",
    says: "The row does not hold what the table asks of it",
  },
  // Two transactions that stood on each other. Trying again is what a project does.
  "40001": {
    code: "write_conflict",
    kind: "conflict",
    says: "Two writes stood on each other, and this one was undone",
  },
  "40P01": {
    code: "write_conflict",
    kind: "conflict",
    says: "Two writes stood on each other, and this one was undone",
  },
  // The user may not. It is a mistake of the deploy, not of whoever asked.
  "42501": {
    code: "database_permission_denied",
    kind: "internal",
    says: "The user of the database may not do that",
  },
};

/** The SQLSTATE of a query the database itself stopped, by `statement_timeout`. */
const STOPPED = "57014";

/**
 * The SQLSTATE of a connection the database closed under us. `25P04` is the one
 * `transaction_timeout` leaves; the `08…` family is a connection that went away. Hyperdrive
 * answers `08006` where a direct connection answers `25P04`, so both are here and neither is
 * read as anything but a connection that is gone.
 */
const GONE = new Set(["25P04", "25P03", "08000", "08003", "08006", "08007", "08P01", "57P01"]);

/** The SQLSTATE of an error of the driver, when it has one. */
function sqlstateOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

/**
 * What the project sees.
 *
 * A connection that is gone, and one that answered nothing at all, take the same road: the
 * raw cut of a socket carries no SQLSTATE, and reading only the code would answer `internal`
 * to the very case this file exists for.
 */
export function failureOf(error: unknown, around: Around): AppError {
  const sqlstate = sqlstateOf(error);
  const gone = around.connectionLost || (sqlstate !== undefined && GONE.has(sqlstate));

  if (gone) {
    if (around.when === "commit_sent") {
      return new AppError({
        kind: "outcome_unknown",
        code: "write_outcome_unknown",
        message: "The commit was sent and the connection went away before it answered",
        cause: error,
      });
    }
    return around.overdue
      ? new AppError({
          kind: "dependency_failed",
          code: "database_timeout",
          message: "The transaction passed its limit of time and was undone",
          cause: error,
        })
      : new AppError({
          kind: "dependency_failed",
          code: "database_unavailable",
          message: "The connection to the database went away, and the transaction was undone",
          cause: error,
        });
  }

  if (sqlstate === STOPPED) {
    return new AppError({
      kind: "dependency_failed",
      code: "database_timeout",
      message: "The query passed its limit of time and was stopped",
      cause: error,
    });
  }

  const known = sqlstate === undefined ? undefined : BY_SQLSTATE[sqlstate];
  if (known !== undefined) {
    return new AppError({
      kind: known.kind,
      code: known.code,
      message: known.says,
      cause: error,
    });
  }

  return new AppError({
    kind: "internal",
    code: "database_failed",
    message: "The database refused the statement",
    cause: error,
  });
}
