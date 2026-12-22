import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, test } from "vitest";
// @ts-expect-error -- the script is JavaScript and has no types of its own.
import { checkBoundaries } from "../scripts/boundaries.mjs";

type Finding = { file: string; specifier?: string; reason: string };

function treeOf(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "boundaries-"));
  for (const [where, text] of Object.entries(files)) {
    const file = join(root, where);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return root;
}

test("the domain may not import hono", () => {
  const root = treeOf({
    "examples/service/src/domain/note.ts": 'import { Hono } from "hono";\nexport const a = Hono;\n',
  });
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.specifier).toBe("hono");
  expect(findings[0]?.file).toBe("examples/service/src/domain/note.ts");
});

test("the framework may not import the platform", () => {
  const root = treeOf({
    "packages/framework/src/index.ts":
      'import { env } from "cloudflare:workers";\nexport const a = env;\n',
  });
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.specifier).toBe("cloudflare:workers");
});

test("a relative import may not leave the package", () => {
  const root = treeOf({
    "packages/framework/src/index.ts": 'export { a } from "../../framework-hono/src/index.js";\n',
  });
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.reason).toContain("leaves packages/framework/src");
});

test("a tree with only allowed imports passes", () => {
  const root = treeOf({
    "packages/framework/src/index.ts":
      'import { getLogger } from "@logtape/logtape";\nexport { getLogger };\n',
    "packages/framework-hono/src/index.ts":
      'import { Hono } from "hono";\nimport { VERSION } from "@middag-io/framework";\nexport { Hono, VERSION };\n',
    "examples/service/src/domain/note.ts":
      'import { VERSION } from "@middag-io/framework";\nexport { VERSION };\n',
    "examples/service/src/app.ts":
      'import { Hono } from "hono";\nimport { z } from "zod";\nimport { VERSION } from "./domain/note.js";\nexport { Hono, z, VERSION };\n',
  });
  expect(checkBoundaries(root)).toHaveLength(0);
});

test("the repository itself stays within the table", () => {
  // The synthetic trees above prove that the script refuses. This proves that what is
  // committed passes it, which is what `npm run check` has to hold.
  expect(checkBoundaries(resolve(import.meta.dirname, ".."))).toEqual([]);
});

test("a workspace with no row in the table is refused", () => {
  // The table is a list, so a package added later is guarded only if somebody remembers
  // it. Reading the folders is what turns forgetting into a red build.
  const root = treeOf({
    "packages/framework-sql/src/index.ts":
      'import { Kysely } from "kysely";\nexport const a = Kysely;\n',
  });
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.file).toBe("packages/framework-sql");
  expect(findings[0]?.reason).toContain("no row in the table");
});

test("an example with no row in the table is refused too", () => {
  const root = treeOf({ "examples/second/src/app.ts": "export const a = 1;\n" });
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.file).toBe("examples/second");
});

test("a workspace that has a row is read, and not only accepted", () => {
  // The row has to be the thing that lets it through, not the mere presence of a folder.
  const root = treeOf({
    "packages/framework/src/index.ts":
      'import { env } from "cloudflare:workers";\nexport const a = env;\n',
  });
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.specifier).toBe("cloudflare:workers");
});
