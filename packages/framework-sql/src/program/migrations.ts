/**
 * The files on disk: their names, their order and what they say about themselves. Nothing
 * here touches a database, so what it refuses it refuses before a runner opens anything.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "@middag-io/framework";

/** Whose file it is. The source and the number together are the key of a migration. */
export type Source = "framework" | "project";

/** A file of migrations, read and measured. */
export interface MigrationFile {
  readonly source: Source;
  /** The four digits at the start of the name, as a number. */
  readonly number: number;
  /** What comes after the digits, without `.sql`. */
  readonly name: string;
  /** The whole name, as it is on disk. */
  readonly file: string;
  readonly sha256: string;
  readonly sql: string;
  /**
   * False when the first line is `-- no-transaction`, which is how a file asks to run
   * alone, for a `create index concurrently` that Postgres refuses inside a transaction.
   */
  readonly inTransaction: boolean;
}

/** `0001_name_of_it.sql`, and nothing else. */
const FILE = /^(\d{4})_([a-z0-9]+(?:_[a-z0-9]+)*)\.sql$/;

/** The first line that takes a file out of its transaction, exactly as it is written. */
const NO_TRANSACTION = "-- no-transaction";

function refuse(code: string, message: string): never {
  throw new AppError({ kind: "invalid", code, message });
}

/** The SHA-256 of a text, lower case hexadecimal, which is what the ledger keeps. */
export function sha256Of(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Whether the first line of a file takes it out of a transaction. The line is read as it
 * is: a `--no-transaction` or a `-- No-Transaction` is a file that stays in one, because a
 * guess here would run a whole file outside the transaction its author counted on.
 */
export function runsAlone(sql: string): boolean {
  const end = sql.indexOf("\n");
  const first = end === -1 ? sql : sql.slice(0, end);
  return first.replace(/\r$/, "") === NO_TRANSACTION;
}

/** The names of the `.sql` files of a folder, sorted, or nothing when there is no folder. */
function sqlFilesOf(folder: string): readonly string[] {
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch (cause) {
    if ((cause as { code?: string }).code === "ENOENT") return [];
    throw new AppError({
      kind: "not_configured",
      code: "migration_folder_unreadable",
      message: `The folder of migrations could not be read: ${folder}`,
      cause,
    });
  }
  const sql = entries.filter((entry) => entry.name.endsWith(".sql"));
  for (const entry of sql) {
    // Refused by name and never followed, as the table of imports refuses one: what it
    // points at is outside the folder whose every byte `contracts/migrations.json` holds,
    // so a link is a migration that the contract cannot freeze.
    if (entry.isSymbolicLink()) {
      refuse(
        "migration_link_refused",
        `A migration is a file, and ${entry.name} is a symbolic link.`,
      );
    }
  }
  return sql
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
}

/**
 * Reads a folder of migrations. A name out of the form and a repeated number are refused
 * here, before the first file runs, which is the point of reading them all first.
 */
export function readMigrations(folder: string, source: Source): readonly MigrationFile[] {
  const files: MigrationFile[] = [];
  const seen = new Map<number, string>();

  for (const file of sqlFilesOf(folder)) {
    const parts = FILE.exec(file);
    if (parts === null) {
      refuse(
        "migration_name_invalid",
        `A migration is named NNNN_name.sql, with four digits and lower case words, ` +
          `and this one is not: ${file}`,
      );
    }
    const number = Number(parts[1]);
    const name = parts[2] as string;

    const taken = seen.get(number);
    if (taken !== undefined) {
      refuse(
        "migration_number_repeated",
        `Two migrations of ${source} have the number ${parts[1] as string}: ` +
          `${taken} and ${file}`,
      );
    }
    seen.set(number, file);

    const sql = readFileSync(join(folder, file), "utf8");
    files.push({
      source,
      number,
      name,
      file,
      sha256: sha256Of(sql),
      sql,
      inTransaction: !runsAlone(sql),
    });
  }

  return files.sort((one, other) => one.number - other.number);
}
