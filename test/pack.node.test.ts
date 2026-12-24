/**
 * What may leave this repository, and what may not. Node.js only: it writes files and
 * runs `tar`.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, test } from "vitest";
// @ts-expect-error -- the script is JavaScript and has no types of its own.
import { ALLOWED, checkPack } from "../scripts/check-pack.mjs";
// @ts-expect-error -- the same.
import { PACKED, atVersion, pack, packagesOf } from "../scripts/pack.mjs";

type Finding = { package: string; about?: string; reason: string };

/** A package as it would be packed: the files, and the manifest. */
type Packed = { name: string; manifest: Record<string, unknown>; files: Record<string, string> };

/** Writes each package as a real `.tgz`, the way `npm pack` lays one out. */
function packedInto(packages: readonly Packed[]): string {
  const out = mkdtempSync(join(tmpdir(), "packed-"));
  for (const one of packages) {
    const where = mkdtempSync(join(tmpdir(), "staged-"));
    const root = join(where, "package");
    const files = { ...one.files, "package.json": `${JSON.stringify(one.manifest, null, 2)}\n` };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const made = spawnSync("tar", ["-czf", join(out, `${one.name}.tgz`), "-C", where, "package"]);
    expect(made.status, `tar of ${one.name}`).toBe(0);
  }
  return out;
}

/** A package with nothing wrong with it. */
function good(name: string, version = "0.1.0"): Packed {
  return {
    name,
    manifest: {
      name: `@middag-io/${name}`,
      version,
      license: "Apache-2.0",
      dependencies: { "@standard-schema/spec": "1.1.0" },
    },
    files: {
      "dist/index.js": "export const VERSION = '0.1.0';\n",
      "src/index.ts": "export const VERSION: string = '0.1.0';\n",
      "README.md": "# a package\n",
      LICENSE: "Apache License 2.0\n",
    },
  };
}

test("a package with nothing wrong with it passes", () => {
  expect(checkPack(packedInto([good("framework"), good("framework-hono")]))).toEqual([]);
});

test("a range that names no version is refused", () => {
  const loose = good("framework-hono");
  loose.manifest["peerDependencies"] = { "@middag-io/framework": "*" };
  const findings = checkPack(packedInto([good("framework"), loose])) as Finding[];

  expect(findings).toHaveLength(1);
  expect(findings[0]?.about).toBe("peerDependencies.@middag-io/framework");
  expect(findings[0]?.reason).toContain("names no version");
});

test("a range that points at this machine is refused too", () => {
  for (const range of ["workspace:^", "file:../framework", "link:../framework"]) {
    const local = good("framework-hono");
    local.manifest["dependencies"] = { "@middag-io/framework": range };
    const findings = checkPack(packedInto([local])) as Finding[];
    expect(findings, range).toHaveLength(1);
    expect(findings[0]?.reason, range).toContain("names no version");
  }
});

test("two packages at different versions are refused", () => {
  const findings = checkPack(
    packedInto([good("framework", "0.1.0"), good("framework-hono", "0.1.1")]),
  ) as Finding[];

  expect(findings).toHaveLength(1);
  expect(findings[0]?.about).toBe("version");
  expect(findings[0]?.reason).toContain("0.1.0, 0.1.1");
});

test("a file that nobody asked to publish is refused", () => {
  const extra = good("framework");
  extra.files[".npmrc"] = "//registry.npmjs.org/:_authToken=SECRET-1\n";
  extra.files["test/secret.test.ts"] = "export const a = 1;\n";
  const findings = checkPack(packedInto([extra])) as Finding[];

  expect(findings.map((one) => one.about).sort()).toEqual([".npmrc", "test/secret.test.ts"]);
  for (const finding of findings) expect(finding.reason).toContain("the file is outside");
});

test("a package with no LICENSE is refused", () => {
  const bare = good("framework");
  delete bare.files["LICENSE"];
  const findings = checkPack(packedInto([bare])) as Finding[];

  expect(findings).toHaveLength(1);
  expect(findings[0]?.about).toBe("LICENSE");
});

test("a folder with no packed file at all is refused", () => {
  // Otherwise a release that packed nothing would read as a release with nothing wrong.
  expect(checkPack(mkdtempSync(join(tmpdir(), "empty-")))).toHaveLength(1);
});

test("the version of the release is written into the packed manifest, and into our own", () => {
  const written = atVersion(
    {
      name: "@middag-io/framework-hono",
      version: "0.0.0",
      peerDependencies: { "@middag-io/framework": "*", hono: "^4.13.0 || ^5.0.0" },
      devDependencies: { "@middag-io/framework": "0.0.0", hono: "5.0.3" },
    },
    "0.1.0",
    new Set(["@middag-io/framework", "@middag-io/framework-hono"]),
  ) as Record<string, Record<string, string>> & { version: string };

  expect(written.version).toBe("0.1.0");
  expect(written["peerDependencies"]?.["@middag-io/framework"]).toBe("0.1.0");
  // What is not ours keeps the range it had.
  expect(written["peerDependencies"]?.["hono"]).toBe("^4.13.0 || ^5.0.0");
  // What only the repository needs does not reach a published package.
  expect(written["devDependencies"]).toBeUndefined();
});

test("a private package under packages/ is never published", () => {
  // The example is private, but it lives in `examples/`, so it was never what this
  // filter was for: a private package put next to the published ones is.
  const root = mkdtempSync(join(tmpdir(), "tree-"));
  for (const [name, manifest] of [
    ["framework", { name: "@middag-io/framework", version: "0.0.0" }],
    ["fixtures", { name: "@middag-io/fixtures", version: "0.0.0", private: true }],
  ] as const) {
    mkdirSync(join(root, "packages", name), { recursive: true });
    writeFileSync(join(root, "packages", name, "package.json"), JSON.stringify(manifest));
  }

  const names = (packagesOf(root) as { manifest: { name: string } }[]).map(
    (one) => one.manifest.name,
  );
  expect(names).toEqual(["@middag-io/framework"]);
});

test("a package that is needed by another is packed before it", () => {
  const packages = packagesOf(resolve(import.meta.dirname, "..")) as {
    manifest: { name: string };
  }[];
  const names = packages.map((one) => one.manifest.name);

  expect(names).toContain("@middag-io/framework");
  expect(names.indexOf("@middag-io/framework")).toBeLessThan(
    names.indexOf("@middag-io/framework-hono"),
  );
  // The example is private, and a private package is never published.
  expect(names).not.toContain("@middag-io/example-service");
});

test("every file a published package declares is one that `pack` copies", () => {
  // `npm pack` reads `files` of the manifest, and `pack.mjs` copies a list of its own
  // into the folder it packs from. What one names and the other does not copy is
  // declared and absent: the tarball goes out without it and nothing says so. That is
  // how `framework-sql` was about to be published with `files: ["migrations"]` and no
  // migration in it, which is the folder its own program reads at run time.
  const packages = packagesOf(resolve(import.meta.dirname, "..")) as {
    manifest: { name: string; files?: string[] };
  }[];

  for (const { manifest } of packages) {
    for (const named of manifest.files ?? []) {
      expect(PACKED, `${manifest.name} declares ${named}`).toContain(named);
    }
  }
});

test("what `pack` copies, `check-pack` accepts", () => {
  // The two lists are written apart and answer the same question, so a folder added to
  // one and not to the other either never leaves or is refused on the way out.
  for (const named of PACKED as string[]) {
    const path = named.includes(".") ? named : `${named}/a-file`;
    expect(
      ALLOWED.some((allowed: string) => path === allowed || path.startsWith(allowed)),
      named,
    ).toBe(true);
  }
});

test("a migration of the framework is not refused on the way out", () => {
  const withMigrations = good("framework-sql");
  withMigrations.files["migrations/postgres/0000_framework_migration.sql"] = "select 1;\n";
  withMigrations.files["migrations/d1/0001_framework_environment.sql"] = "select 1;\n";

  expect(checkPack(packedInto([withMigrations]))).toEqual([]);
});

// `npm pack` is run once for each package, and under the whole suite those three runs
// take longer than the five seconds a test is given by default. The work is the same
// work the release does.
test(
  "the packed database package carries the migrations its program reads",
  { timeout: 60_000 },
  () => {
    // Read from the tarball and not from the tree: what is published is the tarball. The
    // program resolves `<package>/migrations/<dialect>` at run time, from the folder it
    // was installed in, so a tarball without them is a `migrate` that finds nothing.
    const out = mkdtempSync(join(tmpdir(), "released-"));
    pack(resolve(import.meta.dirname, ".."), "0.0.0-packed", out);

    const tarball = join(out, "middag-io-framework-sql-0.0.0-packed.tgz");
    const inside = spawnSync("tar", ["-tzf", tarball], { encoding: "utf8" });
    expect(inside.status, inside.stderr).toBe(0);
    const files = inside.stdout.split("\n").map((line) => line.replace(/^package\//, "").trim());

    expect(files).toContain("migrations/postgres/0000_framework_migration.sql");
    expect(files).toContain("migrations/d1/0001_framework_environment.sql");
  },
);

test("what the README of a package tells people to run is in the package", () => {
  // `framework-sql` was about to be published with its own README saying
  // `psql … -f node_modules/@middag-io/framework-sql/users.sql`, and no `users.sql` in
  // the tarball. The migrations were the same defect and were found by packing the thing
  // and looking inside; this is the rule underneath both, written so that it holds for
  // whatever the next README sends somebody to run.
  const out = mkdtempSync(join(tmpdir(), "readme-"));
  pack(resolve(import.meta.dirname, ".."), "0.0.0-packed", out);

  const packages = packagesOf(resolve(import.meta.dirname, "..")) as {
    folder: string;
    manifest: { name: string };
  }[];
  let named = 0;

  for (const { folder, manifest } of packages) {
    const readme = readFileSync(join(folder, "README.md"), "utf8");
    const short = manifest.name.replace("@middag-io/", "");
    const tarball = join(out, `middag-io-${short}-0.0.0-packed.tgz`);
    const inside = spawnSync("tar", ["-tzf", tarball], { encoding: "utf8" });
    expect(inside.status, inside.stderr).toBe(0);
    const files = inside.stdout.split("\n").map((line) => line.replace(/^package\//, "").trim());

    for (const [, path] of readme.matchAll(
      new RegExp(`node_modules/${manifest.name}/([\\w./-]+)`, "g"),
    )) {
      named += 1;
      expect(files, `${manifest.name} says to use ${path}`).toContain(path);
    }
  }

  // A regular expression that matched nothing would pass every package in silence.
  expect(named).toBeGreaterThan(0);
});
