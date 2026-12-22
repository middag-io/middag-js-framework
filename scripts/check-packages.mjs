// Runs publint and are-the-types-wrong inside the folder of each published package.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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
      'import { VERSION } from "@middag-io/framework";',
      'import { VERSION as TESTING } from "@middag-io/framework/testing";',
      'import { VERSION as ADAPTER } from "@middag-io/framework-hono";',
      "export const seen: string[] = [VERSION, TESTING, ADAPTER];",
      "",
    ].join("\n"),
  );
  const compile = spawnSync(
    join(root, "node_modules", ".bin", "tsc"),
    [
      "--noEmit",
      "--strict",
      "--module",
      "nodenext",
      "--moduleResolution",
      "nodenext",
      "--target",
      "es2024",
      "use.ts",
    ],
    // From the folder itself, so that no `tsconfig.json` of the repository is read.
    { cwd: folder, stdio: "inherit" },
  );
  return compile.status === 0;
}

process.stdout.write("\n== the packed files, in an empty folder ==\n");
if (!checkPacked()) failed = true;

if (failed) process.exit(1);
process.stdout.write("\npackages ready to publish\n");
