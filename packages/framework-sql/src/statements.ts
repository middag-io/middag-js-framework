/**
 * A step of `atomic()` that is not a query of its own, and the mark that says which client
 * made it. The mark is this module's `WeakMap` and never a property of the value given out:
 * a project cannot write one by hand, cannot read what it holds, and cannot pass the step
 * of one client to another. Two copies of this package loaded at once fail closed by
 * construction, because the step of the other copy is in the other copy's map.
 */
import { AppError } from "@middag-io/framework";
import type { Compilable } from "kysely";
import type { Statement } from "./client.js";

/** What a `Statement` holds: the write, how many rows it has to change, and the code. */
export interface Step {
  readonly write: Compilable<unknown>;
  readonly rows: number;
  readonly code: string;
}

/**
 * A code is read by a script, and on D1 it travels inside a message of SQLite and is read
 * back from it. Lower case words joined by `_`, and nothing else: no quote to undo, and
 * nothing that another reader could take for text of its own.
 */
const CODE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

const held = new WeakMap<object, { readonly client: object; readonly step: Step }>();

/**
 * The step of one client, refused before the database sees it when the number of rows or
 * the code is not one that can be carried.
 */
export function heldStep(client: object, step: Step): Statement {
  if (!Number.isSafeInteger(step.rows) || step.rows < 0) {
    throw new AppError({
      kind: "invalid",
      code: "rows_invalid",
      message: "The rows a step has to change are a whole count of 0 or more.",
      fields: ["rows"],
    });
  }
  if (!CODE.test(step.code)) {
    throw new AppError({
      kind: "invalid",
      code: "code_invalid",
      message: "The code of a step is lower case words joined by _, and is never empty.",
      fields: ["code"],
    });
  }
  // The symbol of `Statement` is not exported, so nothing inside the package can write the
  // shape either. What goes out is empty and frozen: everything it stands for is in the map.
  const statement = Object.freeze({}) as Statement;
  held.set(statement, { client, step });
  return statement;
}

/** The step a value stands for, or `statement_unknown` when it is not this client's. */
export function stepOf(client: object, value: unknown): Step {
  // A value that is no object is in no `WeakMap`, so asking is already the whole check.
  const found = held.get(value as object);
  if (found === undefined || found.client !== client) throw statementUnknown();
  return found.step;
}

export function statementUnknown(): AppError {
  return new AppError({
    kind: "internal",
    code: "statement_unknown",
    message: "A step of atomic() is only the one this client made with expectRows().",
  });
}
