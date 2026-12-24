/**
 * The folder the proof runs from, and the one question asked of it: is what arrived here
 * the packed file, or a link to the working tree?
 *
 * This is the check that makes the whole arrangement worth anything. `proof/` is outside
 * the workspaces so that nothing links `@middag-io/framework-sql` to
 * `packages/framework-sql`; this is what notices if something ever does.
 */
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  AT_VERSION,
  checkInstalled,
  installedHere,
  manifestFor,
  tarballOf,
  // @ts-expect-error -- the program is JavaScript and has no types of its own.
} from "../program/staged.mjs";

const NAME = "@middag-io/framework-sql";

/** A folder with `node_modules/@middag-io/framework-sql` in it, however it is asked for. */
function folderWith({ version = AT_VERSION, asLink = false, there = true } = {}): string {
  const folder = mkdtempSync(join(tmpdir(), "staged-"));
  if (!there) return folder;

  const real = join(folder, "packed-package");
  mkdirSync(real, { recursive: true });
  writeFileSync(join(real, "package.json"), JSON.stringify({ name: NAME, version }));

  const where = join(folder, "node_modules", "@middag-io");
  mkdirSync(where, { recursive: true });
  if (asLink) symlinkSync(real, join(where, "framework-sql"));
  else {
    mkdirSync(join(where, "framework-sql"));
    writeFileSync(
      join(where, "framework-sql", "package.json"),
      JSON.stringify({ name: NAME, version }),
    );
  }
  return folder;
}

test("the name of a packed file is what npm calls it", () => {
  expect(tarballOf(NAME, "0.0.0-proof")).toBe("middag-io-framework-sql-0.0.0-proof.tgz");
});

test("the manifest of the staged folder names every package by its packed file", () => {
  const manifest = manifestFor([NAME, "@middag-io/framework"], "0.0.0-proof") as {
    private: boolean;
    dependencies: Record<string, string>;
  };

  expect(manifest.private).toBe(true);
  expect(manifest.dependencies).toEqual({
    "@middag-io/framework-sql": "file:packed/middag-io-framework-sql-0.0.0-proof.tgz",
    "@middag-io/framework": "file:packed/middag-io-framework-0.0.0-proof.tgz",
  });
  // No range, no `*`, no workspace: a file, which is the whole point of this folder.
  for (const range of Object.values(manifest.dependencies)) expect(range).toMatch(/^file:packed\//);
});

test("a package installed from the packed file is a folder of its own", () => {
  const found = installedHere(folderWith(), NAME) as {
    there: boolean;
    real: boolean;
    version: string;
  };

  expect(found).toEqual({ there: true, real: true, version: AT_VERSION });
  expect(checkInstalled(folderWith(), [NAME])).toEqual([]);
});

test("a link where the package should be is refused, by the name of the package", () => {
  // This is what a workspace install leaves behind, and what this whole folder exists to
  // keep out: the proof would read `packages/framework-sql` and answer about the working
  // tree while saying it answered about the release.
  const findings = checkInstalled(folderWith({ asLink: true }), [NAME]) as string[];

  expect(findings).toHaveLength(1);
  expect(findings[0]).toContain(NAME);
  expect(findings[0]).toContain("link");
});

test("a package that was not installed at all is refused", () => {
  const findings = checkInstalled(folderWith({ there: false }), [NAME]) as string[];

  expect(findings).toHaveLength(1);
  expect(findings[0]).toContain("was not installed");
});

test("a package left over from an older run is refused by its version", () => {
  // A folder reused between runs is how a proof ends up answering about the packed files
  // of yesterday.
  const findings = checkInstalled(folderWith({ version: "0.1.0" }), [NAME]) as string[];

  expect(findings).toHaveLength(1);
  expect(findings[0]).toContain("0.1.0");
  expect(findings[0]).toContain(AT_VERSION);
});
