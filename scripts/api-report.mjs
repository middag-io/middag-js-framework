// The report of the public API of every entry of `exports`, one file per entry, written by
// `@microsoft/api-extractor`. `npm run api:update` writes them; `npm run check:api` fails
// when a file and the code have drifted apart.
//
// The report is the readable half of the guard over the contracts. `check-contracts.mjs`
// answers whether a change breaks who uses or implements these types; this answers what
// changed at all, in a diff a person reads in the pull request.
import { Extractor, ExtractorConfig } from "@microsoft/api-extractor";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const write = process.argv.includes("--write");

/** `.` is `api.md`; `./testing` is `api-testing.md`. One file for one entry, by its name. */
export function reportName(entry) {
  const name = entry.replace(/^\.\/?/, "").replace(/\//g, "-");
  return name === "" ? "api.md" : `api-${name}.md`;
}

/** Every published package, with the entries of its `exports` and the types of each. */
export function entriesOf(root) {
  const found = [];
  for (const name of readdirSync(join(root, "packages"))) {
    const folder = join(root, "packages", name);
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    } catch {
      continue;
    }
    for (const [entry, what] of Object.entries(manifest.exports ?? {})) {
      const types = typeof what === "string" ? undefined : what?.types;
      if (typeof types !== "string") {
        found.push({ package: manifest.name, folder, entry, types: undefined });
        continue;
      }
      found.push({ package: manifest.name, folder, entry, types });
    }
  }
  return found;
}

/**
 * Writes the report of one entry into `temp` and answers its text.
 *
 * api-extractor always writes `<name>.api.md` and always compares against its own folder,
 * so it writes into a folder of ours and the comparison is made here: the file in the
 * package is named for the entry it reports, and the message says what to do about it.
 */
function reportOf(one, temp) {
  const config = ExtractorConfig.prepare({
    configObject: {
      projectFolder: one.folder,
      mainEntryPointFilePath: join(one.folder, one.types),
      compiler: { tsconfigFilePath: join(root, "tsconfig.base.json") },
      apiReport: {
        enabled: true,
        reportFolder: temp,
        reportTempFolder: temp,
        reportFileName: "entry",
      },
      docModel: { enabled: false },
      dtsRollup: { enabled: false },
      tsdocMetadata: { enabled: false },
      messages: {
        // The report is about the shape of the API, not about how it is documented.
        extractorMessageReporting: { "ae-missing-release-tag": { logLevel: "none" } },
        tsdocMessageReporting: { default: { logLevel: "none" } },
      },
    },
    configObjectFullPath: join(one.folder, "api-extractor.json"),
    packageJsonFullPath: join(one.folder, "package.json"),
  });
  const result = Extractor.invoke(config, { localBuild: true, showVerboseMessages: false });
  if (!result.succeeded) return undefined;
  return readFileSync(join(temp, "entry.api.md"), "utf8");
}

const temp = mkdtempSync(join(tmpdir(), "api-report-"));
let failed = false;
try {
  for (const one of entriesOf(root)) {
    const where = `${one.package} ${one.entry}`;
    if (one.types === undefined) {
      process.stderr.write(`${where}: the entry of exports names no types, so it has no report\n`);
      failed = true;
      continue;
    }
    const made = reportOf(one, temp);
    const target = join(one.folder, reportName(one.entry));
    const file = join(basename(one.folder), reportName(one.entry));
    if (made === undefined) {
      failed = true;
      process.stderr.write(`${where}: api-extractor could not read the types of this entry\n`);
      continue;
    }
    if (write) {
      writeFileSync(target, made);
      process.stdout.write(`${where}: ${file}\n`);
      continue;
    }
    let held;
    try {
      held = readFileSync(target, "utf8");
    } catch {
      failed = true;
      process.stderr.write(`${where}: ${file} is not there. Run \`npm run api:update\`.\n`);
      continue;
    }
    if (held === made) {
      process.stdout.write(`${where}: ${file}\n`);
      continue;
    }
    failed = true;
    process.stderr.write(
      `${where}: ${file} is not what the code says. Run \`npm run api:update\` and read the diff.\n`,
    );
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}

if (failed) process.exit(1);
process.stdout.write(write ? "\nthe reports are written\n" : "\nthe reports match the code\n");
