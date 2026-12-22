/**
 * What may leave this repository, and what may not. Node.js only: it writes files and
 * runs `tar`.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, test } from "vitest";
// @ts-expect-error -- the script is JavaScript and has no types of its own.
import { checkPack } from "../scripts/check-pack.mjs";
// @ts-expect-error -- the same.
import { atVersion, packagesOf } from "../scripts/pack.mjs";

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
  for (const finding of findings) expect(finding.reason).toContain("outside dist, src");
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
