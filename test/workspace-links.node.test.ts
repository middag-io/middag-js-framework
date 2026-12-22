import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
// @ts-expect-error -- the script is JavaScript and has no types of its own.
import { workspacesOf } from "../scripts/boundaries.mjs";

const root = resolve(import.meta.dirname, "..");

type Manifest = {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

function manifestOf(where: string): Manifest {
  return JSON.parse(readFileSync(resolve(root, where, "package.json"), "utf8")) as Manifest;
}

/**
 * The release writes one version into every package of the repository. A workspace that
 * asks a sibling for an exact version stops being satisfied by the folder the moment that
 * version moves, and npm goes to the registry for a version that is not published yet:
 * `npm ci` of the release pull request answers 404 and the release cannot be checked.
 *
 * Asking for `*` keeps the sibling resolving to the folder, whatever the version says.
 */
test("a workspace asks a sibling for `*`, so a version bump cannot send npm to the registry", () => {
  const { folders, links, unreadable } = workspacesOf(root) as {
    folders: string[];
    links: string[];
    unreadable: string[];
  };
  expect(links).toEqual([]);
  expect(unreadable).toEqual([]);

  const names = new Set(folders.map((where) => manifestOf(where).name));
  expect(names.has("@middag-io/framework")).toBe(true);

  const wrong: string[] = [];
  for (const where of folders) {
    const manifest = manifestOf(where);
    for (const field of ["dependencies", "devDependencies", "peerDependencies"] as const) {
      for (const [asked, range] of Object.entries(manifest[field] ?? {})) {
        if (names.has(asked) && range !== "*") {
          wrong.push(`${where}: ${field}.${asked} asks for ${range}, not *`);
        }
      }
    }
  }
  expect(wrong).toEqual([]);
});
