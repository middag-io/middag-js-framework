// Checks the direction of the imports: a package or an example may only name the
// dependencies of its own row, and a relative import may not leave its own tree. A
// workspace with no row is refused, so that a package added later cannot be left
// unguarded by forgetting the table.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

/**
 * Each area is a folder, read against the root, with the names it may import.
 * The first area whose folder contains the file wins, so the narrower one comes first.
 */
export const AREAS = [
  {
    area: "examples/service/src/domain",
    tree: "examples/service/src",
    allow: ["@middag-io/framework"],
  },
  {
    area: "examples/service/src",
    tree: "examples/service/src",
    allow: [
      "@middag-io/framework",
      "@middag-io/framework-hono",
      "hono",
      "zod",
      "@hono/node-server",
    ],
  },
  {
    // Only this file sees LogTape, so that the library inside the log can change later.
    area: "packages/framework/src/log.ts",
    tree: "packages/framework/src",
    allow: ["@logtape/logtape", "@logtape/redaction", "@standard-schema/spec"],
  },
  {
    area: "packages/framework/src",
    tree: "packages/framework/src",
    allow: ["@standard-schema/spec"],
  },
  {
    area: "packages/framework-hono/src",
    tree: "packages/framework-hono/src",
    allow: ["@middag-io/framework", "hono", "@standard-schema/spec"],
  },
];

const SOURCE = /\.(ts|tsx|mts|cts)$/;

/** Where a workspace lives. Every folder found here needs its row in the table. */
const WORKSPACES = ["packages", "examples"];

function filesOf(folder) {
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    const full = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...filesOf(full));
    else if (entry.isFile() && SOURCE.test(entry.name)) found.push(full);
  }
  return found;
}

/** `@scope/name/sub` and `name/sub` both answer the name of the package. */
export function packageOf(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

function foldersOf(root, where) {
  let entries;
  try {
    entries = readdirSync(resolve(root, where), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.filter((entry) => entry.isDirectory()).map((entry) => `${where}/${entry.name}`);
}

/**
 * A workspace that no row covers would be read by nobody, and the build would say that
 * its imports are fine because it never looked at them. That silence is the failure this
 * guards against, so it is a finding of its own.
 *
 * A row covers a workspace only when its `area` is the whole of `<workspace>/src`. A row
 * for a single file, such as the one that lets `log.ts` see LogTape, reads that file and
 * nothing else, so it leaves the rest of the workspace unread and does not count.
 */
export function workspacesWithNoRow(root, areas = AREAS) {
  const covered = new Set(areas.map(({ area }) => area));
  const missing = [];
  for (const where of WORKSPACES) {
    for (const folder of foldersOf(root, where)) {
      if (!covered.has(`${folder}/src`)) missing.push(folder);
    }
  }
  return missing;
}

export function checkBoundaries(root, areas = AREAS) {
  const findings = [];

  for (const folder of workspacesWithNoRow(root, areas)) {
    findings.push({
      file: folder,
      reason: "the workspace has no row in the table of imports",
    });
  }

  for (const { area, tree, allow } of areas) {
    const areaFolder = resolve(root, area);
    const treeFolder = resolve(root, tree);
    let found;
    try {
      found = statSync(areaFolder);
    } catch {
      continue;
    }
    // An area is a folder, or a single file when one file alone may import something.
    const inArea = found.isDirectory() ? filesOf(areaFolder) : [areaFolder];
    for (const file of inArea) {
      // A narrower area already answered for this file.
      const owner = areas.find((candidate) => {
        const folder = resolve(root, candidate.area) + sep;
        return (file + sep).startsWith(folder);
      });
      if (owner.area !== area) continue;
      const read = ts.preProcessFile(readFileSync(file, "utf8"), true, true);
      const named = [
        ...read.importedFiles,
        ...(read.ambientExternalModules ?? []).map((name) => ({ fileName: name })),
      ];
      for (const { fileName: specifier } of named) {
        const where = relative(root, file).split(sep).join("/");
        if (specifier.startsWith(".")) {
          const target = resolve(dirname(file), specifier);
          if (!(target + sep).startsWith(treeFolder + sep)) {
            findings.push({
              file: where,
              specifier,
              reason: `a relative import leaves ${tree}`,
            });
          }
          continue;
        }
        if (!allow.includes(packageOf(specifier))) {
          findings.push({
            file: where,
            specifier,
            reason: `${area} may not import ${packageOf(specifier)}`,
          });
        }
      }
    }
  }
  return findings;
}

const calledDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (calledDirectly) {
  const root = process.argv[2] ?? resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const findings = checkBoundaries(root);
  for (const finding of findings) {
    const what = finding.specifier === undefined ? "" : `${finding.specifier}: `;
    process.stderr.write(`${finding.file}: ${what}${finding.reason}\n`);
  }
  if (findings.length > 0) {
    process.stderr.write(`${findings.length} finding(s) against the table.\n`);
    process.exit(1);
  }
  process.stdout.write("imports within the table\n");
}
