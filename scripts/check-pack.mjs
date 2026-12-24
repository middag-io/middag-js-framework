// Reads the files that `scripts/pack.mjs` wrote and refuses what may not be published.
// It reads the tarballs, and never the working tree: what is checked is what goes out.
//
//   node scripts/check-pack.mjs <folder of .tgz>
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/**
 * What a published package may carry. Everything else is a finding.
 *
 * Written by hand and never read from `files` of the manifest: a manifest that says
 * `files: ["."]` would then teach this guard to accept everything, which is the one
 * answer it may not give. `migrations/` is the folder of SQL that `framework-sql`
 * publishes and its program reads once installed.
 */
export const ALLOWED = [
  "dist/",
  "migrations/",
  "src/",
  "users.sql",
  "README.md",
  "LICENSE",
  "package.json",
];

/** A range that names no version at all, or names a place on this machine. */
const NOT_A_VERSION = ["*", "workspace:", "file:", "link:", "portal:"];

function tar(args) {
  const read = spawnSync("tar", args, { encoding: "utf8" });
  if (read.status !== 0) throw new Error(`tar ${args.join(" ")} failed: ${read.stderr}`);
  return read.stdout;
}

/** Everything one tarball carries, with the `package/` that npm puts in front removed. */
function insideOf(tarball) {
  return tar(["-tzf", tarball])
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.replace(/^package\//, ""))
    .filter((line) => line.length > 0 && !line.endsWith("/"));
}

function manifestOf(tarball) {
  return JSON.parse(tar(["-xzOf", tarball, "package/package.json"]));
}

/**
 * What is wrong with the packed files of a folder. An empty list is what lets a release
 * go out, so each finding says the package, what it is about and why.
 */
export function checkPack(folder) {
  const findings = [];
  const tarballs = readdirSync(folder)
    .filter((name) => name.endsWith(".tgz"))
    .sort()
    .map((name) => join(folder, name));

  if (tarballs.length === 0) {
    findings.push({ package: folder, reason: "no packed file was found" });
    return findings;
  }

  const versions = new Map();

  for (const tarball of tarballs) {
    const inside = insideOf(tarball);
    const manifest = manifestOf(tarball);
    const name = manifest.name ?? tarball;
    versions.set(name, manifest.version);

    for (const where of ["dependencies", "peerDependencies", "optionalDependencies"]) {
      for (const [needed, range] of Object.entries(manifest[where] ?? {})) {
        const wrong = NOT_A_VERSION.find(
          (bad) => String(range) === bad || String(range).startsWith(bad),
        );
        if (wrong !== undefined) {
          findings.push({
            package: name,
            about: `${where}.${needed}`,
            reason: `the range is "${range}", which names no version that a registry has`,
          });
        }
      }
    }

    for (const path of inside) {
      if (!ALLOWED.some((allowed) => path === allowed || path.startsWith(allowed))) {
        findings.push({
          package: name,
          about: path,
          reason:
            "the file is outside dist, migrations, src, users.sql, README.md, LICENSE and package.json",
        });
      }
    }

    if (!inside.includes("LICENSE")) {
      findings.push({ package: name, about: "LICENSE", reason: "the package carries no LICENSE" });
    }
  }

  const said = [...new Set(versions.values())];
  if (said.length > 1) {
    findings.push({
      package: [...versions.keys()].join(", "),
      about: "version",
      reason: `the packages are at different versions: ${said.sort().join(", ")}`,
    });
  }

  return findings;
}

const calledDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (calledDirectly) {
  const folder = process.argv[2];
  if (folder === undefined) {
    process.stderr.write("node scripts/check-pack.mjs <folder of .tgz>\n");
    process.exit(1);
  }
  const findings = checkPack(resolve(folder));
  for (const finding of findings) {
    const about = finding.about === undefined ? "" : `${finding.about}: `;
    process.stderr.write(`${finding.package}: ${about}${finding.reason}\n`);
  }
  if (findings.length > 0) {
    process.stderr.write(`${findings.length} finding(s) in the packed files.\n`);
    process.exit(1);
  }
  process.stdout.write("the packed files may be published\n");
}
