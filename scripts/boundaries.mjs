// Checks the direction of the imports: a package or an example may only name the
// dependencies of its own row, and a relative import may not leave its own tree. A
// workspace with no row is refused, so that a package added later cannot be left
// unguarded by forgetting the table.
//
// Everything here fails closed. What the script cannot read it refuses by name: a
// symbolic link, a `workspaces` pattern of a shape it does not know. A guard that
// skips in silence is worse than no guard, because the build says yes for it.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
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
      "@middag-io/framework-sql",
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
  {
    // The program `framework-sql`, which is a runner a pipeline calls and not a library:
    // it reads its arguments, its files and its environment from Node.js. The rest of the
    // package is what a service loads, sees none of this, and keeps the row below. A row
    // for part of a package is how `log.ts` already sees LogTape alone.
    area: "packages/framework-sql/src/program",
    tree: "packages/framework-sql/src",
    allow: [
      "@middag-io/framework",
      "kysely",
      "pg",
      "node:crypto",
      "node:fs",
      "node:path",
      "node:url",
      "node:util",
    ],
  },
  {
    // The Worker of the proof of middag-io/middag-js-framework#27. It may name only the
    // packages that are published, because it runs from the folder they were installed
    // into from the packed files, where nothing else is. A relative import that leaves
    // its folder is refused like any other, and that is the rule that matters here: a
    // reach into `packages/` would make the proof answer about the working tree.
    //
    // The program beside it is `.mjs` and is read by nobody here: it is the host, it
    // runs from the repository, and it uses what the repository has. What it may not do
    // is reach into the Worker's imports, and it does not — it spawns `wrangler`.
    area: "proof/hyperdrive/worker",
    tree: "proof/hyperdrive/worker",
    allow: ["@middag-io/framework", "@middag-io/framework-hono", "@middag-io/framework-sql"],
  },
  {
    // The only place that sees a database driver. `kysely` builds the query and its types
    // stay in sight; `pg` speaks to Postgres, and `pg-cloudflare` is the socket it speaks
    // through inside a Worker. D1 is a binding of the runtime and is named by no import.
    area: "packages/framework-sql/src",
    tree: "packages/framework-sql/src",
    allow: ["@middag-io/framework", "kysely", "pg", "pg-cloudflare"],
  },
];

const SOURCE = /\.(ts|tsx|mts|cts)$/;

function entriesOf(folder) {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * The source files of a folder, and the symbolic links met on the way.
 *
 * A link is never followed. `readdirSync` answers `isSymbolicLink()` for one, and
 * neither `isDirectory()` nor `isFile()`, so following it was never the behaviour:
 * what a link pointed at was read by nobody and refused by nobody. It is a finding
 * of its own now, because what it points at is by definition outside the tree the
 * table governs, and a tree that walks links can also walk in a circle.
 */
function filesOf(folder) {
  const files = [];
  const links = [];
  for (const entry of entriesOf(folder)) {
    const full = join(folder, entry.name);
    if (entry.isSymbolicLink()) {
      links.push(full);
    } else if (entry.isDirectory()) {
      const inner = filesOf(full);
      files.push(...inner.files);
      links.push(...inner.links);
    } else if (entry.isFile() && SOURCE.test(entry.name)) {
      files.push(full);
    }
  }
  return { files, links };
}

/** `@scope/name/sub` and `name/sub` both answer the name of the package. */
export function packageOf(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/**
 * The manifest at the root, or why there is none to read.
 *
 * A file that is not there and a file that is not JSON are two different things to go
 * and fix, so they are two different answers.
 */
function manifestOf(root) {
  let text;
  try {
    text = readFileSync(resolve(root, "package.json"), "utf8");
  } catch {
    return { why: "there is no package.json at the root to read the workspaces from" };
  }
  try {
    return { manifest: JSON.parse(text) };
  } catch {
    return { why: "the package.json at the root is not JSON, so its workspaces cannot be read" };
  }
}

/**
 * The `workspaces` of the manifest at the root: the only list of what a workspace is.
 *
 * Reading the folders of `packages/` and `examples/` instead would both invent
 * workspaces that npm does not have — `packages/node_modules` is a folder and never a
 * workspace — and miss the ones it does, since a repository that adds `apps/*` to its
 * manifest gets no guard from a list written here.
 *
 * `{ patterns, unreadable, noList }`. An empty list of workspaces is a repository that
 * declares none, and is no finding. **No list at all is a finding**: without it this
 * script reads nothing and answers that every import is fine, which is the one answer
 * it must never give by accident.
 */
function workspacePatterns(root) {
  const { manifest, why } = manifestOf(root);
  if (why !== undefined) return { patterns: [], unreadable: [], noList: why };

  if (manifest.workspaces === undefined) {
    return {
      patterns: [],
      unreadable: [],
      noList: "the package.json at the root declares no workspaces",
    };
  }
  // npm takes a list; yarn also takes `{ packages: [...] }`. Anything else is a field
  // that is there and says nothing this script can read, which is not the same as a
  // field that is not there.
  const declared = Array.isArray(manifest.workspaces)
    ? manifest.workspaces
    : manifest.workspaces?.packages;
  if (!Array.isArray(declared)) {
    return {
      patterns: [],
      unreadable: [],
      noList: "the workspaces of the package.json at the root is not a list",
    };
  }

  const patterns = [];
  const unreadable = [];
  for (const pattern of declared) {
    if (typeof pattern === "string") patterns.push(pattern);
    else unreadable.push(JSON.stringify(pattern));
  }
  return { patterns, unreadable, noList: undefined };
}

/**
 * The workspaces the manifest declares:
 * `{ folders, links, unreadable, absent, noList }`.
 *
 * Two shapes are read, which is what npm's own manifest holds here: `folder/*`, and a
 * plain path naming one workspace. Any other pattern is `unreadable` and becomes a
 * finding — a pattern this script passes over in silence is a workspace it never
 * guards, which is the failure the whole check exists for.
 *
 * `!packages/one` is one of those. npm reads it as an exclusion and this script does
 * not read it at all, and the two ways of being wrong are not the same: guessing at it
 * would take a workspace **out** of the guard on this script's own reading of somebody
 * else's rule, which is the one mistake a guard may not make. It is refused by name,
 * and whoever needs the shape teaches the script to read it.
 *
 * A plain path naming a folder that is not there is `absent`: npm refuses such a
 * workspace outright, so it is nearly always a typo, and a typo that reads as "nothing
 * to guard here" is how a workspace goes unread.
 */
export function workspacesOf(root) {
  const declared = workspacePatterns(root);
  const folders = [];
  const links = [];
  const unreadable = [...declared.unreadable];
  const absent = [];

  for (const pattern of declared.patterns) {
    if (pattern.startsWith("!") || pattern.includes("**")) {
      unreadable.push(pattern);
      continue;
    }
    if (pattern.endsWith("/*")) {
      const where = pattern.slice(0, -2);
      if (where.includes("*")) {
        unreadable.push(pattern);
        continue;
      }
      for (const entry of entriesOf(resolve(root, where))) {
        // npm never reads one as a workspace, and `packages/node_modules` is a folder
        // that any install can leave behind.
        if (entry.name === "node_modules") continue;
        const folder = `${where}/${entry.name}`;
        if (entry.isSymbolicLink()) links.push(folder);
        else if (entry.isDirectory()) folders.push(folder);
      }
      continue;
    }
    if (pattern.includes("*")) {
      unreadable.push(pattern);
      continue;
    }
    const entry = entriesOf(resolve(root, dirname(pattern))).find(
      (found) => found.name === basename(pattern),
    );
    if (entry === undefined) {
      absent.push(pattern);
      continue;
    }
    if (entry.isSymbolicLink()) links.push(pattern);
    else if (entry.isDirectory()) folders.push(pattern);
    else absent.push(pattern);
  }

  return { folders, links, unreadable, absent, noList: declared.noList };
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
  return workspacesOf(root).folders.filter((folder) => !covered.has(`${folder}/src`));
}

export function checkBoundaries(root, areas = AREAS) {
  const findings = [];
  const workspaces = workspacesOf(root);

  for (const folder of workspacesWithNoRow(root, areas)) {
    findings.push({
      file: folder,
      reason: "the workspace has no row in the table of imports",
    });
  }

  for (const folder of workspaces.links) {
    findings.push({
      file: folder,
      reason: "the workspace is a symbolic link, and what it points at is outside the table",
    });
  }

  for (const pattern of workspaces.unreadable) {
    findings.push({
      file: pattern,
      reason: "this script cannot read the workspaces pattern, so it guards nothing under it",
    });
  }

  for (const pattern of workspaces.absent) {
    findings.push({
      file: pattern,
      reason: "the workspaces pattern names no folder, so the workspace it meant is unread",
    });
  }

  if (workspaces.noList !== undefined) {
    findings.push({
      file: "package.json",
      reason: `${workspaces.noList}, so no workspace of this tree is guarded`,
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
    const read = found.isDirectory() ? filesOf(areaFolder) : { files: [areaFolder], links: [] };
    for (const link of read.links) {
      findings.push({
        file: relative(root, link).split(sep).join("/"),
        reason: "a symbolic link is read by nobody, and what it points at is outside the table",
      });
    }
    for (const file of read.files) {
      // A narrower area already answered for this file.
      const owner = areas.find((candidate) => {
        const folder = resolve(root, candidate.area) + sep;
        return (file + sep).startsWith(folder);
      });
      if (owner.area !== area) continue;
      const seen = ts.preProcessFile(readFileSync(file, "utf8"), true, true);
      // A triple-slash `/// <reference types="x" />` names a package as surely as an
      // import does, and `preProcessFile` answers it apart from the imports, in
      // `typeReferenceDirectives`. Reading only `importedFiles` left `packages/framework`
      // able to take the types of any package in the tree with the check still green.
      // `libReferenceDirectives` is left out on purpose: `/// <reference lib="dom" />`
      // names a library of TypeScript itself, never a package.
      const named = [
        ...seen.importedFiles,
        ...(seen.typeReferenceDirectives ?? []),
        ...(seen.referencedFiles ?? []),
        ...(seen.ambientExternalModules ?? []).map((name) => ({ fileName: name })),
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
