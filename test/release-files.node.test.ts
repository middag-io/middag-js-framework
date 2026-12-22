import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const root = resolve(import.meta.dirname, "..");

/** What Prettier itself says about a path, instead of reading `.prettierignore`. */
function ignored(where: string): boolean {
  const said = execFileSync(
    resolve(root, "node_modules", ".bin", "prettier"),
    ["--file-info", where],
    { cwd: root, encoding: "utf8" },
  );
  return (JSON.parse(said) as { ignored: boolean }).ignored;
}

/**
 * release-please writes these two on every release: the manifest compact, on one line,
 * and the changelog in the shape its own template gives it. Neither is written by hand
 * and neither is Prettier's to reformat.
 *
 * Checking them does not make them tidy: it makes `format:check` fail inside the release
 * pull request, which is the one pull request nobody can fix by hand without fighting the
 * tool that wrote it. No release can be green while they are checked.
 */
test("the files release-please writes are not Prettier's to check", () => {
  expect(ignored(".release-please-manifest.json")).toBe(true);
  expect(ignored("CHANGELOG.md")).toBe(true);
});

test("a file that is ours is still checked", () => {
  // Without this, ignoring everything would pass the test above.
  expect(ignored("package.json")).toBe(false);
  expect(ignored("README.md")).toBe(false);
});
