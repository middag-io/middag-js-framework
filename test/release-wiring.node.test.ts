/**
 * Every package that is published has to be named in each of the four places that carry
 * it out of here. A package added to `packages/` is packed by `scripts/pack.mjs` on its
 * own, because that script is written over the folder; the four below are lists written
 * by hand, and a list written by hand is a list somebody forgets. A forgotten name is a
 * package that is built, checked, tagged — and never published, or published without its
 * version being bumped, which is worse.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
// @ts-expect-error -- the script is JavaScript and has no types of its own.
import { packagesOf } from "../scripts/pack.mjs";

const root = resolve(import.meta.dirname, "..");

/** The short name of every package of `packages/` that is not private. */
const published: string[] = (packagesOf(root) as { manifest: { name: string } }[]).map((one) =>
  one.manifest.name.replace("@middag-io/", ""),
);

const publishWorkflow = readFileSync(join(root, ".github/workflows/publish.yml"), "utf8");

test("there is more than one published package, so the lists below say something", () => {
  // A repository with one package would pass every test here by accident.
  expect(published.length).toBeGreaterThan(1);
  expect(published).toContain("framework");
});

test("release-please writes the version into the manifest of each published package", () => {
  const config = JSON.parse(readFileSync(join(root, "release-please-config.json"), "utf8")) as {
    packages: Record<
      string,
      { "extra-files"?: { type: string; path: string; jsonpath: string }[] }
    >;
  };
  const written = (config.packages["."]?.["extra-files"] ?? []).map((one) => one.path);

  for (const name of published) {
    expect(written, `${name} takes the version of the release`).toContain(
      `packages/${name}/package.json`,
    );
  }
});

test("the workflow publishes each package to both registries", () => {
  // Two loops, one for GitHub Packages and one for npm, each with the names written out.
  const loops = [...publishWorkflow.matchAll(/for NAME in ([^;]+); do/g)].map((found) =>
    (found[1] ?? "").trim().split(/\s+/),
  );

  expect(loops.length, "the two loops that publish").toBe(2);
  for (const loop of loops) {
    for (const name of published) expect(loop, `${name} is published`).toContain(name);
  }
});

test("the job that installs from npm installs every published package", () => {
  // What a person who never saw this repository gets. A package left out of this line is
  // one nobody ever installed from a registry.
  for (const name of published) {
    expect(publishWorkflow, `${name} is installed from npm`).toContain(
      `"@middag-io/${name}@$VERSION"`,
    );
  }
});
