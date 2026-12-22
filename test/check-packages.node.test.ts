/**
 * The guard that reads what the published types of each package name.
 *
 * It exists because the packed compile beside it cannot see this: that one installs every
 * package of the repository into one folder, so a name one package forgot to declare is
 * installed anyway by another that did. Measured on `main` before this: taking
 * `@standard-schema/spec` out of `@middag-io/framework` alone left `npm run check` green
 * and ending with `packages ready to publish`, while a consumer who installed only that
 * package could not compile `config.d.ts`.
 *
 * Node.js only: it reads and writes folders.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
// @ts-expect-error -- the script is JavaScript and has no types of its own.
import { undeclaredTypeImports } from "../scripts/check-packages.mjs";

type Finding = { file: string; specifier: string };

/** A package folder with a manifest and whatever declaration files the test wants. */
function packageOf(manifest: Record<string, unknown>, files: Record<string, string> = {}): string {
  const where = mkdtempSync(join(tmpdir(), "packed-check-"));
  writeFileSync(join(where, "package.json"), JSON.stringify(manifest));
  for (const [name, text] of Object.entries(files)) {
    const file = join(where, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return where;
}

test("a name the types use and the manifest does not declare is a finding", () => {
  const where = packageOf(
    { name: "@middag-io/framework", dependencies: { "@logtape/logtape": "2.4.3" } },
    { "dist/config.d.ts": 'import type { S } from "@standard-schema/spec";\nexport type T = S;\n' },
  );

  expect(undeclaredTypeImports(where) as Finding[]).toEqual([
    { file: "dist/config.d.ts", specifier: "@standard-schema/spec" },
  ]);
});

test("a name another package declares does not help this one", () => {
  const hono = packageOf(
    { name: "@middag-io/framework-hono", dependencies: { "@standard-schema/spec": "1.1.0" } },
    { "dist/route.d.ts": 'import type { S } from "@standard-schema/spec";\nexport type T = S;\n' },
  );
  const framework = packageOf(
    { name: "@middag-io/framework" },
    { "dist/config.d.ts": 'import type { S } from "@standard-schema/spec";\nexport type T = S;\n' },
  );

  expect(undeclaredTypeImports(hono) as Finding[]).toEqual([]);
  expect(undeclaredTypeImports(framework) as Finding[]).toHaveLength(1);
});

test("a dependency and a peer both count as declared", () => {
  const where = packageOf(
    {
      name: "@middag-io/framework-hono",
      dependencies: { "@standard-schema/spec": "1.1.0" },
      peerDependencies: { "@middag-io/framework": "0.0.0", hono: "^4" },
    },
    {
      "dist/app.d.ts":
        'import type { Context } from "@middag-io/framework";\n' +
        'import type { Hono } from "hono";\n' +
        'import type { S } from "@standard-schema/spec";\n' +
        "export type T = [Context, Hono, S];\n",
    },
  );

  expect(undeclaredTypeImports(where) as Finding[]).toEqual([]);
});

test("a deep path counts as the package it comes from", () => {
  const where = packageOf(
    { name: "a", dependencies: { "@middag-io/framework": "0.0.0", hono: "^4" } },
    {
      "dist/deep.d.ts":
        'import type { A } from "@middag-io/framework/testing";\n' +
        'import type { B } from "hono/jsx";\n' +
        "export type T = [A, B];\n",
    },
  );

  expect(undeclaredTypeImports(where) as Finding[]).toEqual([]);
});

test("what is of the package itself, of the runtime, or relative, is not a name to declare", () => {
  const where = packageOf(
    { name: "@middag-io/framework" },
    {
      "dist/index.d.ts":
        'import type { A } from "./log.js";\n' +
        'import type { B } from "../other/thing.js";\n' +
        'import type { C } from "node:fs";\n' +
        'import type { D } from "@middag-io/framework";\n' +
        "export type T = [A, B, C, D];\n",
    },
  );

  expect(undeclaredTypeImports(where) as Finding[]).toEqual([]);
});

test("every declaration is read, however deep, and nothing else is", () => {
  const where = packageOf(
    { name: "a" },
    {
      "dist/one.d.ts": 'import type { A } from "first";\nexport type T = A;\n',
      "dist/deep/two.d.ts": 'import type { B } from "second";\nexport type T = B;\n',
      // Not a declaration: what it names is for whoever builds the package, not for
      // whoever installs it.
      "dist/three.js": 'import { c } from "third";\nexport const C = c;\n',
    },
  );

  const found = (undeclaredTypeImports(where) as Finding[]).map((one) => one.specifier).sort();
  expect(found).toEqual(["first", "second"]);
});

test("a name used twice in one file is said once", () => {
  const where = packageOf(
    { name: "a" },
    {
      "dist/one.d.ts":
        'import type { A } from "same";\nimport type { B } from "same";\nexport type T = [A, B];\n',
    },
  );

  expect(undeclaredTypeImports(where) as Finding[]).toEqual([
    { file: "dist/one.d.ts", specifier: "same" },
  ]);
});

test("a package that was never built has nothing to say, and does not throw", () => {
  const where = packageOf({ name: "a", dependencies: {} });

  expect(undeclaredTypeImports(where) as Finding[]).toEqual([]);
});

test("the packages of this repository declare every name their types use", async () => {
  const { readdirSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const packages = resolve(import.meta.dirname, "..", "packages");
  const folders = readdirSync(packages, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(packages, entry.name));

  expect(folders.length).toBeGreaterThan(0);
  for (const folder of folders) {
    expect(undeclaredTypeImports(folder) as Finding[]).toEqual([]);
  }
});
