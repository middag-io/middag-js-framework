import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, test } from "vitest";
// @ts-expect-error -- the script is JavaScript and has no types of its own.
import { checkBoundaries } from "../scripts/boundaries.mjs";

type Finding = { file: string; specifier?: string; reason: string };

function treeOf(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "boundaries-"));
  // The manifest is what says where a workspace lives, so every tree has one. A test
  // that wants another shape of `workspaces` writes its own `package.json` over this.
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ private: true, workspaces: ["packages/*", "examples/*"] }),
  );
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
    // Only `log.ts` may see LogTape, so that is where the import lives.
    "packages/framework/src/log.ts":
      'import { getLogger } from "@logtape/logtape";\nexport { getLogger };\n',
    "packages/framework/src/index.ts": 'export { getLogger } from "./log.js";\n',
    "packages/framework-hono/src/index.ts":
      'import { Hono } from "hono";\nimport { VERSION } from "@middag-io/framework";\nexport { Hono, VERSION };\n',
    "examples/service/src/domain/note.ts":
      'import { VERSION } from "@middag-io/framework";\nexport { VERSION };\n',
    "examples/service/src/app.ts":
      'import { Hono } from "hono";\nimport { z } from "zod";\nimport { VERSION } from "./domain/note.js";\nexport { Hono, z, VERSION };\n',
  });
  expect(checkBoundaries(root)).toHaveLength(0);
});

test("a workspace with no row in the table is refused", () => {
  // The table is a list, so a package added later is guarded only if somebody remembers
  // it. Reading the folders is what turns forgetting into a red build.
  //
  // The name here is one the repository will never have. An earlier version of this test
  // used `framework-sql`, the package that was expected next, and the day it was added the
  // test went red for the one reason that is not a finding: the row was there.
  const root = treeOf({
    "packages/framework-second/src/index.ts":
      'import { Kysely } from "kysely";\nexport const a = Kysely;\n',
  });
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.file).toBe("packages/framework-second");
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

test("the file that has its own row is read like any other", () => {
  // Its row widens what it may import; it does not take it out of the reading. Without
  // this, a row for one file could quietly become a hole where nobody looks at all.
  const root = treeOf({
    "packages/framework/src/log.ts": 'import { Hono } from "hono";\nexport { Hono };\n',
  });
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.file).toBe("packages/framework/src/log.ts");
  expect(findings[0]?.specifier).toBe("hono");
});

test("a relative import may not leave the tree, not even from the file with its own row", () => {
  const root = treeOf({
    "packages/framework/src/log.ts": 'import { a } from "../../other/src/a.js";\nexport { a };\n',
  });
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.reason).toContain("leaves packages/framework/src");
});

test("a workspace that only a row for one file covers is refused", () => {
  // A row for a single file reads that file and nothing else, so `config.ts` below would
  // never be looked at. Covering a workspace means reading the whole of its `src`, and
  // this holds whatever order the rows of the table happen to be in.
  const root = treeOf({
    "packages/framework/src/log.ts":
      'import { getLogger } from "@logtape/logtape";\nexport { getLogger };\n',
    "packages/framework/src/config.ts":
      'import { env } from "cloudflare:workers";\nexport const a = env;\n',
  });
  const onlyOneFile = [
    {
      area: "packages/framework/src/log.ts",
      tree: "packages/framework/src",
      allow: ["@logtape/logtape"],
    },
  ];
  const findings = checkBoundaries(root, onlyOneFile) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.file).toBe("packages/framework");
  expect(findings[0]?.reason).toContain("no row in the table");
});

test("a workspace that has a row and no src folder is read as empty", () => {
  // Nothing to read is not the same as nothing read: the row says who governs it, and
  // there are no sources. A workspace whose code lives outside `src/` is a limit of the
  // script, written down in AGENTS.md.
  const root = treeOf({ "packages/framework/package.json": "{}\n" });
  expect(checkBoundaries(root)).toEqual([]);
});

test("a triple-slash reference to a package is an import like any other", () => {
  // `ts.preProcessFile` answers these apart from the imports. While only `importedFiles`
  // was read, this file took the types of hono with the check green and `tsc` happy:
  // the types of any package in the tree were one comment away from any package.
  const root = treeOf({
    "packages/framework/src/index.ts": '/// <reference types="hono" />\nexport const a = 1;\n',
  });
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.file).toBe("packages/framework/src/index.ts");
  expect(findings[0]?.specifier).toBe("hono");
});

test("a triple-slash reference to a file may not leave the tree either", () => {
  const root = treeOf({
    "packages/framework/src/index.ts":
      '/// <reference path="../../framework-hono/src/index.ts" />\nexport const a = 1;\n',
  });
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.reason).toContain("leaves packages/framework/src");
});

test("a reference to a library of TypeScript is not a package", () => {
  const root = treeOf({
    "packages/framework/src/index.ts": '/// <reference lib="dom" />\nexport const a = 1;\n',
  });
  expect(checkBoundaries(root)).toEqual([]);
});

test("a workspace that is a symbolic link is refused", () => {
  // `readdirSync` calls a link neither a folder nor a file, so what it pointed at was
  // read by nobody and refused by nobody: a whole package outside the table, with the
  // build green. Refused by name, and never followed — what it points at is outside the
  // tree the table governs, and following would also let the walk go round in a circle.
  const root = treeOf({
    "packages/framework/src/index.ts": "export const a = 1;\n",
    "outside/src/index.ts": 'import { Kysely } from "kysely";\nexport const a = Kysely;\n',
  });
  symlinkSync(join(root, "outside"), join(root, "packages", "framework-sql"));
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.file).toBe("packages/framework-sql");
  expect(findings[0]?.reason).toContain("symbolic link");
});

test("a symbolic link inside a package is refused too", () => {
  const root = treeOf({
    "packages/framework/src/index.ts": "export const a = 1;\n",
    "outside/secret.ts": 'import { Kysely } from "kysely";\nexport const a = Kysely;\n',
  });
  symlinkSync(join(root, "outside"), join(root, "packages", "framework", "src", "linked"));
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.file).toBe("packages/framework/src/linked");
  expect(findings[0]?.reason).toContain("symbolic link");
});

test("a folder that the manifest does not name is no workspace", () => {
  // `packages/node_modules` is what any install can leave behind, and reading the
  // folders of `packages/` called it a workspace with no row and failed the build.
  const root = treeOf({
    "packages/framework/src/index.ts": "export const a = 1;\n",
    "packages/node_modules/kysely/package.json": "{}\n",
    "packages/node_modules/kysely/src/index.ts":
      'import { Hono } from "hono";\nexport const a = Hono;\n',
  });
  expect(checkBoundaries(root)).toEqual([]);
});

test("the manifest is what says where a workspace lives", () => {
  // A repository that adds a folder of workspaces gets the guard with it, and a folder
  // the manifest does not name is not guarded by accident.
  const root = treeOf({ "apps/site/src/index.ts": "export const a = 1;\n" });
  expect(checkBoundaries(root)).toEqual([]);

  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ private: true, workspaces: ["packages/*", "examples/*", "apps/*"] }),
  );
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.file).toBe("apps/site");
  expect(findings[0]?.reason).toContain("no row in the table");
});

test("a workspaces pattern this script cannot read is a finding, never a silence", () => {
  const root = treeOf({ "packages/framework/src/index.ts": "export const a = 1;\n" });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ private: true, workspaces: ["packages/*", "examples/**/pkg"] }),
  );
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.file).toBe("examples/**/pkg");
  expect(findings[0]?.reason).toContain("cannot read the workspaces pattern");
});

test("a plain path in workspaces names one workspace", () => {
  const root = treeOf({ "tools/build/src/index.ts": "export const a = 1;\n" });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ private: true, workspaces: ["packages/*", "examples/*", "tools/build"] }),
  );
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.file).toBe("tools/build");
});

test("a tree with no list of workspaces to read says so", () => {
  // The silence this guards against is its own: without the list the script reads no
  // workspace at all and answers that every import is fine, which is the one answer it
  // must never give by accident. Each way of having no list is its own sentence,
  // because each is a different thing to go and fix.
  const evil = {
    "packages/evil/src/index.ts": 'import { Kysely } from "kysely";\nexport const a = Kysely;\n',
  };
  const cases: [string, string | undefined, string][] = [
    ["no manifest at all", undefined, "there is no package.json at the root"],
    ["a manifest that is not JSON", "{ not json", "is not JSON"],
    ["a manifest with no workspaces", '{ "private": true }', "declares no workspaces"],
    [
      "workspaces that is not a list",
      '{ "private": true, "workspaces": "packages/*" }',
      "is not a list",
    ],
  ];

  for (const [name, manifest, said] of cases) {
    const root = treeOf(evil);
    if (manifest === undefined) rmSync(join(root, "package.json"));
    else writeFileSync(join(root, "package.json"), manifest);

    const findings = checkBoundaries(root) as Finding[];
    expect(findings, name).toHaveLength(1);
    expect(findings[0]?.file, name).toBe("package.json");
    expect(findings[0]?.reason, name).toContain(said);
    expect(findings[0]?.reason, name).toContain("no workspace of this tree is guarded");
  }
});

test("a declared empty list of workspaces is no finding", () => {
  // A repository may have none. That is a list that says so, not a list that is missing.
  const root = treeOf({});
  writeFileSync(join(root, "package.json"), JSON.stringify({ private: true, workspaces: [] }));
  expect(checkBoundaries(root)).toEqual([]);
});

test("an exclusion in workspaces is refused, never guessed at", () => {
  // npm reads `!packages/evil` as an exclusion and this script does not read it at all.
  // Guessing would take a workspace out of the guard on this script's reading of
  // somebody else's rule, which is the one mistake a guard may not make.
  const root = treeOf({
    "packages/framework/src/index.ts": "export const a = 1;\n",
    "packages/evil/src/index.ts": 'import { Kysely } from "kysely";\nexport const a = Kysely;\n',
  });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ private: true, workspaces: ["packages/*", "!packages/evil"] }),
  );
  const findings = checkBoundaries(root) as Finding[];
  // The exclusion itself, and `packages/evil`, which is still read because it was not
  // taken out of the walk.
  expect(findings.map((finding) => finding.file)).toEqual(["packages/evil", "!packages/evil"]);
  expect(findings[1]?.reason).toContain("cannot read the workspaces pattern");
});

test("a workspaces pattern that names no folder is a finding", () => {
  // npm refuses such a workspace outright, so it is nearly always a typo — and a typo
  // that reads as "nothing to guard here" is how a workspace goes unread.
  const root = treeOf({ "packages/framework/src/index.ts": "export const a = 1;\n" });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ private: true, workspaces: ["packages/*", "tools/typo"] }),
  );
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.file).toBe("tools/typo");
  expect(findings[0]?.reason).toContain("names no folder");
});

test("an entry of workspaces that is not a name is refused too", () => {
  const root = treeOf({ "packages/framework/src/index.ts": "export const a = 1;\n" });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ private: true, workspaces: ["packages/*", { packages: "evil" }] }),
  );
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.reason).toContain("cannot read the workspaces pattern");
});

test("the repository itself stays within the table", () => {
  // The synthetic trees above prove that the script refuses. This proves that what is
  // committed passes it, which is what `npm run check` has to hold.
  expect(checkBoundaries(resolve(import.meta.dirname, ".."))).toEqual([]);
});

test("only log.ts may import LogTape", () => {
  const root = treeOf({
    "packages/framework/src/log.ts":
      'import { redactByField } from "@logtape/redaction";\nexport { redactByField };\n',
    "packages/framework/src/config.ts":
      'import { getLogger } from "@logtape/logtape";\nexport { getLogger };\n',
  });
  const findings = checkBoundaries(root) as Finding[];
  expect(findings).toHaveLength(1);
  expect(findings[0]?.file).toBe("packages/framework/src/config.ts");
  expect(findings[0]?.specifier).toBe("@logtape/logtape");
});

test("a file area that is not there is passed over", () => {
  // `packages/framework/src/log.ts` is a row of the table; a tree without it still answers.
  const root = treeOf({
    "packages/framework-hono/src/index.ts": 'import { Hono } from "hono";\nexport { Hono };\n',
  });
  expect(checkBoundaries(root)).toHaveLength(0);
});
