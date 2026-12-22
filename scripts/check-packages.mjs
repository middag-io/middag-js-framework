// Runs publint and are-the-types-wrong inside the folder of each published package.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { checkPack } from "./check-pack.mjs";
import { pack } from "./pack.mjs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packages = readdirSync(join(root, "packages"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => join(root, "packages", entry.name));

/**
 * Every bare name that the published types of one package name, and whether that package
 * declares it.
 *
 * This is what the packed compile below cannot see. It installs every package of the
 * repository into one folder, so a name that one package forgot to declare is installed
 * anyway by another that did, and the compile is green. The consumer who installs only
 * the first one is the one who finds out — and the design says a project uses only the
 * packages it needs, and that the first one works alone.
 *
 * Only the published types are read, because they are what reaches that consumer: what a
 * `.d.ts` names has to be reachable from the manifest beside it.
 */
export function undeclaredTypeImports(where) {
  const manifest = JSON.parse(readFileSync(join(where, "package.json"), "utf8"));
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
    manifest.name,
  ]);

  const findings = [];
  for (const file of declarationsIn(join(where, "dist"))) {
    const text = readFileSync(file, "utf8");
    for (const named of namesIn(text)) {
      if (declared.has(named) || declared.has(packageOf(named))) continue;
      findings.push({ file: relative(where, file), specifier: named });
    }
  }
  return findings;
}

/** Every `.d.ts` under a folder, and nothing else. A folder that is not there has none. */
function declarationsIn(folder) {
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    const here = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...declarationsIn(here));
    else if (entry.name.endsWith(".d.ts")) found.push(here);
  }
  return found.sort();
}

/**
 * The bare names a declaration file imports. A name that starts with `.` or with `/` is
 * of the package itself, and `node:` is of the runtime.
 */
function namesIn(text) {
  const names = new Set();
  for (const [, named] of text.matchAll(/(?:from|import)\s*["']([^"']+)["']/g)) {
    if (named.startsWith(".") || named.startsWith("/") || named.startsWith("node:")) continue;
    names.add(named);
  }
  return [...names].sort();
}

/** `@scope/name/deep` and `name/deep` both come from the package `@scope/name`, `name`. */
function packageOf(named) {
  const parts = named.split("/");
  return named.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

const steps = [
  ["publint", []],
  ["attw", ["--pack", ".", "--profile", "esm-only"]],
];

/**
 * The packed files are installed in an empty folder and one import of each is compiled.
 * This is what proves that `@standard-schema/spec` is a dependency and not only a
 * development one: without it the public types do not compile for who installs them.
 *
 * Both halves of that sentence are checked here, because for a long time only the first
 * was. While no public type named `StandardSchemaV1`, taking the dependency out of both
 * manifests left this check green and the comment false; it became true again when
 * `loadConfig` arrived, by luck of the surface growing and not by anything this script
 * did. So the file compiled below **uses** `loadConfig`, and then the same file is
 * compiled once more with `@standard-schema/spec` taken out of the folder, where it has
 * to fail. A check that would pass either way proves nothing.
 */
function checkPacked() {
  const folder = mkdtempSync(join(tmpdir(), "packed-"));
  writeFileSync(
    join(folder, "package.json"),
    JSON.stringify({ name: "packed-check", private: true, type: "module" }, null, 2),
  );
  const tarballs = [];
  for (const where of packages) {
    const pack = spawnSync("npm", ["pack", "--pack-destination", folder, "--json"], {
      cwd: where,
      encoding: "utf8",
    });
    if (pack.status !== 0) {
      process.stderr.write(pack.stderr ?? "");
      return false;
    }
    const [made] = JSON.parse(pack.stdout);
    tarballs.push(join(folder, made.filename));
  }

  const hono = JSON.parse(
    readFileSync(join(root, "packages", "framework-hono", "package.json"), "utf8"),
  ).devDependencies.hono;
  const install = spawnSync(
    "npm",
    ["install", "--no-audit", "--no-fund", ...tarballs, `hono@${hono}`],
    {
      cwd: folder,
      stdio: "inherit",
    },
  );
  if (install.status !== 0) return false;

  writeFileSync(
    join(folder, "use.ts"),
    [
      'import { loadConfig, VERSION } from "@middag-io/framework";',
      'import type { ConfigSource, LoadedConfig } from "@middag-io/framework";',
      'import { VERSION as TESTING } from "@middag-io/framework/testing";',
      'import { VERSION as ADAPTER } from "@middag-io/framework-hono";',
      "",
      "export const seen: string[] = [VERSION, TESTING, ADAPTER];",
      "",
      "// `loadConfig` takes a Standard Schema, so naming what it answers is what makes",
      "// `@standard-schema/spec` load-bearing for whoever installs the package.",
      "declare const sources: readonly ConfigSource[];",
      "declare const schema: {",
      '  readonly "~standard": {',
      "    readonly version: 1;",
      '    readonly vendor: "check";',
      "    readonly validate: (value: unknown) => { readonly value: { port: number } };",
      "    readonly types: { readonly input: unknown; readonly output: { port: number } };",
      "  };",
      "};",
      "export const settings: Promise<LoadedConfig<{ port: number }>> = loadConfig({",
      "  schema,",
      "  sources,",
      "});",
      "",
    ].join("\n"),
  );

  const tsc = join(root, "node_modules", ".bin", "tsc");
  // From the folder itself, so that no `tsconfig.json` of the repository is read.
  const args = [
    "--noEmit",
    "--strict",
    "--module",
    "nodenext",
    "--moduleResolution",
    "nodenext",
    "--target",
    "es2024",
    "use.ts",
  ];
  const compile = spawnSync(tsc, args, { cwd: folder, stdio: "inherit" });
  if (compile.status !== 0) return false;

  process.stdout.write("\n== the same file, with @standard-schema/spec taken away ==\n");
  rmSync(join(folder, "node_modules", "@standard-schema"), { recursive: true, force: true });
  const without = spawnSync(tsc, args, { cwd: folder, encoding: "utf8" });
  if (without.status === 0) {
    process.stderr.write(
      "The packed files still compile with @standard-schema/spec gone, so this check no " +
        "longer proves it is a dependency. Make `use.ts` name a public type that needs " +
        "it, or say plainly that nothing public does.\n",
    );
    return false;
  }
  process.stdout.write("it stops compiling, so the dependency is load-bearing\n");
  return true;
}

const calledDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (calledDirectly) {
  let failed = false;

  for (const folder of packages) {
    for (const [command, args] of steps) {
      process.stdout.write(`\n== ${command} in ${folder} ==\n`);
      const run = spawnSync(join(root, "node_modules", ".bin", command), args, {
        cwd: folder,
        stdio: "inherit",
      });
      if (run.status !== 0) failed = true;
    }
  }

  // Each package on its own, before they are all put in one folder together.
  process.stdout.write("\n== what the published types of each package name ==\n");
  for (const folder of packages) {
    const undeclared = undeclaredTypeImports(folder);
    for (const finding of undeclared) {
      process.stderr.write(
        `${relative(root, folder)}: ${finding.file} names ${finding.specifier}, which this ` +
          "package does not declare. Whoever installs only this one has types that do not " +
          "compile; another package of the repository declaring it does not help them.\n",
      );
    }
    if (undeclared.length > 0) failed = true;
    else process.stdout.write(`${relative(root, folder)}: every name it uses, it declares\n`);
  }

  process.stdout.write("\n== the packed files, in an empty folder ==\n");
  if (!checkPacked()) failed = true;

  // What `scripts/pack.mjs` would send to a registry, read from the tarballs themselves.
  process.stdout.write("\n== what the release would publish ==\n");
  const packedAt = mkdtempSync(join(tmpdir(), "release-"));
  // The version of the next release, which is what the packed files would carry. The root
  // of the workspace has none of its own.
  const released = JSON.parse(readFileSync(join(root, ".release-please-manifest.json"), "utf8"));
  const version = released["."];
  pack(root, version, packedAt);
  const findings = checkPack(packedAt);
  for (const finding of findings) {
    const about = finding.about === undefined ? "" : `${finding.about}: `;
    process.stderr.write(`${finding.package}: ${about}${finding.reason}\n`);
  }
  if (findings.length > 0) {
    process.stderr.write(`${findings.length} finding(s) in the packed files.\n`);
    failed = true;
  } else {
    process.stdout.write(`the packed files of ${version} may be published\n`);
  }

  if (failed) process.exit(1);
  process.stdout.write("\npackages ready to publish\n");
}
