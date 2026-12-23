/**
 * A released migration never changes. This reads every file of
 * `packages/framework-sql/migrations` and holds it against `contracts/migrations.json`:
 * a file whose bytes changed, or that is no longer there, fails here, and no label on the
 * pull request lets it through — a database that already ran it cannot be asked to run it
 * again, so there is no upgrade note that would make it safe.
 *
 * A file that is new is not a break, and it is not a silence either: it has to be written
 * into the contract, the same way `api.md` is written after a change of the public types.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MIGRATIONS = join(ROOT, "packages", "framework-sql", "migrations");
const CONTRACT = join(ROOT, "contracts", "migrations.json");

/** Every `.sql` of every dialect, by the path the contract names it with. */
export function filesOf(folder = MIGRATIONS) {
  const found = new Map();
  for (const dialect of readdirSync(folder, { withFileTypes: true })) {
    if (!dialect.isDirectory()) continue;
    for (const file of readdirSync(join(folder, dialect.name), { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".sql")) continue;
      const text = readFileSync(join(folder, dialect.name, file.name), "utf8");
      found.set(`${dialect.name}/${file.name}`, createHash("sha256").update(text).digest("hex"));
    }
  }
  return found;
}

/** What is wrong, by name, or nothing at all. */
export function checkMigrations(found, contract) {
  const findings = [];
  const held = contract.files ?? {};

  for (const [path, sha] of Object.entries(held)) {
    const now = found.get(path);
    if (now === undefined) {
      findings.push(`${path} is in the contract and is no longer there.`);
    } else if (now !== sha) {
      findings.push(
        `${path} changed after it was released. A migration that already ran somewhere ` +
          `cannot be rewritten: write a new one.`,
      );
    }
  }
  for (const path of found.keys()) {
    if (!(path in held)) {
      findings.push(
        `${path} is not in contracts/migrations.json. A new migration is added to it, so ` +
          `that the next change to the file is seen.`,
      );
    }
  }
  return findings;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const contract = JSON.parse(readFileSync(CONTRACT, "utf8"));
  const findings = checkMigrations(filesOf(), contract);
  for (const finding of findings) console.error(finding);
  if (findings.length > 0) {
    console.error(`\n${findings.length} migration(s) of the framework are not what was released.`);
    process.exitCode = 1;
  } else {
    console.log(`the ${filesOf().size} migrations of the framework are what was released`);
  }
}
