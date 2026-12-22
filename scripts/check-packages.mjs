// Runs publint and are-the-types-wrong inside the folder of each published package.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packages = readdirSync(join(root, "packages"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => join(root, "packages", entry.name));

const steps = [
  ["publint", []],
  ["attw", ["--pack", ".", "--profile", "esm-only"]],
];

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

process.stdout.write("\n== the packed files, in an empty folder ==\n");
if (!checkPacked()) failed = true;

if (failed) process.exit(1);
process.stdout.write("\npackages ready to publish\n");
