/**
 * The folder the proof really runs from: the packed files, installed.
 *
 * `middag-io/middag-js-framework#27` asks that the proof install the packages from the
 * packed files and not from the folders of the repository, and that is the whole reason
 * `proof/` is not a workspace here. A workspace would make `npm ci` at the root link
 * `node_modules/@middag-io/framework-sql` to `packages/framework-sql`, and then the
 * Worker would resolve its imports against the working tree whatever this folder holds —
 * a green answer about the wrong files, which is the shape of nearly every defect found
 * in this repository.
 *
 * So the staging is the proof's first step, and `installedHere()` is asked afterwards
 * whether what arrived is a folder of its own and not a link somewhere else.
 */
import { spawnSync } from "node:child_process";
import { cpSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The version the packed files carry. It is not a release: it names this run. */
export const AT_VERSION = "0.0.0-proof";

/** What `npm pack` calls the file of a package of ours. */
export function tarballOf(name, version = AT_VERSION) {
  return `${name.replace("@", "").replace("/", "-")}-${version}.tgz`;
}

/** The manifest of the staged folder: every package of ours, each by its packed file. */
export function manifestFor(names, version = AT_VERSION) {
  return {
    name: "proof-hyperdrive-staged",
    private: true,
    type: "module",
    dependencies: Object.fromEntries(
      names.map((name) => [name, `file:packed/${tarballOf(name, version)}`]),
    ),
  };
}

function ran(command, args, options) {
  const done = spawnSync(command, args, { encoding: "utf8", ...options });
  if (done.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} left with ${done.status}: ${done.stderr ?? ""}`);
  }
  return done.stdout ?? "";
}

/**
 * Packs every public package of the repository, installs the files into `folder`, and
 * copies the Worker in beside them.
 *
 * `npm install` and not `npm ci`: there is no lock file for a folder that is made new
 * each time, and the packages whose behaviour is being proved are the three `file:`
 * ones, which a lock file would not change.
 */
export function stage({ root, folder, names, version = AT_VERSION, run = ran }) {
  mkdirSync(join(folder, "packed"), { recursive: true });
  run(
    "node",
    [join(root, "scripts/pack.mjs"), "--version", version, "--out", join(folder, "packed")],
    {
      cwd: root,
    },
  );

  writeFileSync(
    join(folder, "package.json"),
    `${JSON.stringify(manifestFor(names, version), null, 2)}\n`,
  );
  cpSync(join(root, "proof/hyperdrive/worker"), join(folder, "worker"), { recursive: true });
  cpSync(join(root, "proof/hyperdrive/worker/wrangler.jsonc"), join(folder, "wrangler.jsonc"));

  run("npm", ["install", "--no-audit", "--no-fund"], { cwd: folder });
  return folder;
}

/**
 * What a package in the staged folder really is.
 *
 * `real` is false for a symbolic link, which is what a workspace install leaves behind
 * and what this whole arrangement exists to keep out. `version` is read from the
 * manifest that was installed, so a folder that holds an older install says so.
 */
export function installedHere(folder, name) {
  const where = join(folder, "node_modules", name);
  let link;
  try {
    link = lstatSync(where);
  } catch {
    return { there: false, real: false, version: undefined };
  }
  const manifest = JSON.parse(readFileSync(join(where, "package.json"), "utf8"));
  return { there: true, real: !link.isSymbolicLink(), version: manifest.version };
}

/** What is wrong with a staged folder, read package by package. An empty list is the good answer. */
export function checkInstalled(folder, names, version = AT_VERSION) {
  const findings = [];
  for (const name of names) {
    const found = installedHere(folder, name);
    if (!found.there) {
      findings.push(`${name} was not installed into the folder the proof runs from`);
      continue;
    }
    if (!found.real) {
      findings.push(
        `${name} is a link, so the proof would read the working tree and not the packed file`,
      );
    }
    if (found.version !== version) {
      findings.push(
        `${name} is at ${found.version}, and the files packed for this run are ${version}`,
      );
    }
  }
  return findings;
}

/** Builds the Worker from the staged folder, with the wrangler of the repository. */
export function buildWorker({ root, folder, into, run = ran }) {
  run(
    join(root, "node_modules/.bin/wrangler"),
    ["deploy", "--dry-run", "--outdir", into, "--config", join(folder, "wrangler.jsonc")],
    { cwd: folder, env: { ...process.env, WRANGLER_HIDE_BANNER: "true" } },
  );
  return join(into, "main.js");
}
