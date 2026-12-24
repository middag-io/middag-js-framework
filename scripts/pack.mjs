// Packs every public package of `packages/` at one exact version. It copies each one to
// a folder of its own, writes the version there — also in a dependency on another of
// ours — and runs `npm pack`. The file it writes is the file that is published: nothing
// is packed from the working tree, where a version is `0.0.0` and a peer is `*`.
//
//   node scripts/pack.mjs --version 0.1.0 --out "$(mktemp -d)"
//
// Written over `packages/*` and not over a pair of names: the design has seven packages,
// all at one version, and a list of two would have to be reopened at the next one.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * What a published package may carry, and nothing else.
 *
 * `users.sql` is here for the same reason as `migrations`: the README of `framework-sql`
 * tells whoever owns the database to run `node_modules/@middag-io/framework-sql/users.sql`
 * once, before the first migration, and a package that does not carry it sends them to a
 * file that is not there.
 *
 * `migrations` is here because `framework-sql` ships the migrations of the framework and
 * its own program reads them from `<package>/migrations/<dialect>` at run time. A folder
 * that a manifest names in `files` and this list does not copy is declared and absent:
 * `npm pack` writes the tarball from this staged folder, so what was never copied here
 * never leaves, and nothing says so. `test/pack.node.test.ts` holds the two lists
 * together.
 */
export const PACKED = [
  "dist",
  "migrations",
  "src",
  "users.sql",
  "README.md",
  "LICENSE",
  "package.json",
];

/** The public packages, in the order they are published: what is needed comes first. */
export function packagesOf(root) {
  const folders = readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, "packages", entry.name));
  const read = folders
    .map((folder) => ({
      folder,
      manifest: JSON.parse(readFileSync(join(folder, "package.json"), "utf8")),
    }))
    .filter(({ manifest }) => manifest.private !== true);
  // A package that another one of ours needs is published before it.
  const ours = new Set(read.map(({ manifest }) => manifest.name));
  const needs = ({ manifest }) =>
    Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies }).filter((name) =>
      ours.has(name),
    ).length;
  return read.sort((one, other) => needs(one) - needs(other));
}

/** Writes the exact version, here and in whatever of ours this package names. */
export function atVersion(manifest, version, ours) {
  const written = { ...manifest, version };
  for (const where of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    const given = manifest[where];
    if (given === undefined) continue;
    written[where] = Object.fromEntries(
      Object.entries(given).map(([name, range]) => [name, ours.has(name) ? version : range]),
    );
  }
  // `devDependencies` are of the repository and never reach a published package.
  delete written.devDependencies;
  return written;
}

export function pack(root, version, out) {
  mkdirSync(out, { recursive: true });
  const packages = packagesOf(root);
  const ours = new Set(packages.map(({ manifest }) => manifest.name));
  const made = [];

  for (const { folder, manifest } of packages) {
    const staged = join(out, manifest.name.replace("/", "__"));
    mkdirSync(staged, { recursive: true });

    for (const name of PACKED) {
      const from = join(folder, name);
      if (name === "package.json" || !existsSync(from)) continue;
      cpSync(from, join(staged, name), { recursive: true });
    }
    writeFileSync(
      join(staged, "package.json"),
      `${JSON.stringify(atVersion(manifest, version, ours), null, 2)}\n`,
    );

    const packed = spawnSync("npm", ["pack", "--pack-destination", out], {
      cwd: staged,
      encoding: "utf8",
    });
    if (packed.status !== 0) {
      process.stderr.write(packed.stderr ?? "");
      throw new Error(`npm pack failed for ${manifest.name}`);
    }
    made.push({ name: manifest.name, staged, tarball: join(out, packed.stdout.trim()) });
  }
  return made;
}

const calledDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (calledDirectly) {
  const given = process.argv.slice(2);
  const valueOf = (name) => {
    const at = given.indexOf(name);
    return at === -1 ? undefined : given[at + 1];
  };
  const version = valueOf("--version");
  const out = valueOf("--out");
  if (version === undefined || out === undefined) {
    process.stderr.write("node scripts/pack.mjs --version <x.y.z> --out <folder>\n");
    process.exit(1);
  }
  for (const { name, tarball } of pack(ROOT, version, resolve(out))) {
    process.stdout.write(`${name} ${version}: ${tarball}\n`);
  }
}
