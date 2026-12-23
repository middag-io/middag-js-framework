/**
 * The contract of the migrations: a released file never changes. This is the check itself
 * under test, because a check of this kind is the easiest thing in a repository to leave
 * green forever.
 */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
// @ts-expect-error -- a script of the repository, written in JavaScript.
import { checkMigrations, filesOf } from "../scripts/check-migrations.mjs";

const contract: { files: Record<string, string> } = JSON.parse(
  readFileSync(new URL("../contracts/migrations.json", import.meta.url), "utf8"),
);

const found = filesOf() as Map<string, string>;

test("the migrations of the framework are the ones the contract holds", () => {
  expect(checkMigrations(found, contract)).toEqual([]);
});

test("the contract is not empty, so that passing it means something", () => {
  expect(Object.keys(contract.files).length).toBeGreaterThan(0);
  expect(found.size).toBe(Object.keys(contract.files).length);
});

test("a copy of the contract with one digit different fails", () => {
  for (const [path, sha] of Object.entries(contract.files)) {
    const digit = sha[0] === "0" ? "1" : "0";
    const changed = { files: { ...contract.files, [path]: `${digit}${sha.slice(1)}` } };
    const findings = checkMigrations(found, changed) as string[];
    expect(findings, `${path} with one digit changed`).toHaveLength(1);
    expect(findings[0]).toContain(path);
    expect(findings[0]).toContain("changed after it was released");
  }
});

test("a file that is in the contract and no longer on disk fails", () => {
  const findings = checkMigrations(found, {
    files: { ...contract.files, "postgres/9999_gone.sql": "a".repeat(64) },
  }) as string[];
  expect(findings).toHaveLength(1);
  expect(findings[0]).toContain("no longer there");
});

test("a file on disk that the contract does not name fails, rather than passing unread", () => {
  const short = { files: { ...contract.files } };
  const [first] = Object.keys(short.files);
  delete short.files[first as string];
  const findings = checkMigrations(found, short) as string[];
  expect(findings).toHaveLength(1);
  expect(findings[0]).toContain("is not in contracts/migrations.json");
});
