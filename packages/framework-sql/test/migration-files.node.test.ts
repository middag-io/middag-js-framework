/**
 * The files, before any database. What is refused here is refused before a runner opens a
 * connection, which is what lets a bad folder change nothing at all.
 */
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { isAppError } from "@middag-io/framework";
import { readMigrations, runsAlone, sha256Of } from "../src/program/migrations.js";

function folderOf(files: Readonly<Record<string, string>>): string {
  const folder = mkdtempSync(join(tmpdir(), "framework-sql-files-"));
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(folder, name), sql);
  return folder;
}

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (cause) {
    return isAppError(cause) ? cause.code : `not an AppError: ${String(cause)}`;
  }
  return "nothing was refused";
}

test("a file is NNNN_name.sql, and a name out of the form is refused by its code", () => {
  expect(codeOf(() => readMigrations(folderOf({ "1_one.sql": "" }), "project"))).toBe(
    "migration_name_invalid",
  );
  expect(codeOf(() => readMigrations(folderOf({ "001_one.sql": "" }), "project"))).toBe(
    "migration_name_invalid",
  );
  expect(codeOf(() => readMigrations(folderOf({ "0001-one.sql": "" }), "project"))).toBe(
    "migration_name_invalid",
  );
  expect(codeOf(() => readMigrations(folderOf({ "0001_One.sql": "" }), "project"))).toBe(
    "migration_name_invalid",
  );
  expect(codeOf(() => readMigrations(folderOf({ "0001_.sql": "" }), "project"))).toBe(
    "migration_name_invalid",
  );
});

test("a repeated number is refused, and the message names both files", () => {
  const folder = folderOf({ "0002_one.sql": "select 1", "0002_two.sql": "select 2" });
  let message = "";
  try {
    readMigrations(folder, "project");
  } catch (cause) {
    message = (cause as Error).message;
  }
  expect(codeOf(() => readMigrations(folder, "project"))).toBe("migration_number_repeated");
  expect(message).toContain("0002_one.sql");
  expect(message).toContain("0002_two.sql");
});

test("files come back in the order of their numbers, whatever the folder says", () => {
  const folder = folderOf({
    "0010_ten.sql": "select 10",
    "0002_two.sql": "select 2",
    "0001_one.sql": "select 1",
  });
  expect(readMigrations(folder, "project").map((file) => file.number)).toEqual([1, 2, 10]);
});

test("what is not a .sql file is not a migration", () => {
  const folder = folderOf({ "0001_one.sql": "select 1", "README.md": "# not a migration" });
  mkdirSync(join(folder, "0002_a_folder.sql"));
  expect(readMigrations(folder, "project").map((file) => file.file)).toEqual(["0001_one.sql"]);
});

test("a folder that is not there holds no migrations, and is not an error", () => {
  expect(readMigrations(join(tmpdir(), "no-such-folder-of-migrations"), "project")).toEqual([]);
});

test("only the first line, written exactly, takes a file out of its transaction", () => {
  expect(runsAlone("-- no-transaction\ncreate index concurrently i on t (c);")).toBe(true);
  expect(runsAlone("-- no-transaction\r\ncreate index concurrently i on t (c);")).toBe(true);
  expect(runsAlone("-- no-transaction")).toBe(true);
  // A guess here would run a whole file outside the transaction its author counted on.
  expect(runsAlone("--no-transaction\nselect 1")).toBe(false);
  expect(runsAlone("-- No-Transaction\nselect 1")).toBe(false);
  expect(runsAlone("select 1\n-- no-transaction")).toBe(false);
  expect(runsAlone("select 1")).toBe(false);
});

test("the sha is of what the file says, and two files that say the same have the same one", () => {
  const folder = folderOf({ "0001_one.sql": "select 1\n", "0002_two.sql": "select 1\n" });
  const [one, two] = readMigrations(folder, "project");
  expect(one?.sha256).toBe(sha256Of("select 1\n"));
  expect(one?.sha256).toBe(two?.sha256);
  expect(one?.sha256).toMatch(/^[0-9a-f]{64}$/);
});

test("a symbolic link is refused by name, and never read for what it points at", () => {
  const folder = folderOf({ "0001_one.sql": "select 1\n" });
  symlinkSync(join(folder, "0001_one.sql"), join(folder, "0002_two.sql"));
  // Dropping it in silence would be worse than refusing it: the contract of migrations
  // holds the bytes of every file of the framework, and what a link points at is outside.
  expect(codeOf(() => readMigrations(folder, "project"))).toBe("migration_link_refused");
});
