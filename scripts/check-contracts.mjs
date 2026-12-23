// Says whether the public types of this repository have broken what somebody already
// wrote against them. `typescript` is the only dependency, because this has to run
// against a package taken from npm, where nothing of ours is installed.
//
// How it reads a change, and why in two directions. A consumer holds a value of the type
// and reads it: for them the new type has to be usable where the old one was, so **new is
// assigned to old**. An adapter writes a value of the type: for them the old type has to
// still be accepted where the new one is asked for, so **old is assigned to new**. A type
// that both sides touch has to pass both. A function or a class is only ever called, so
// only the first direction is asked of it.
//
// The step that turns a method into a property is not a detail. TypeScript compares the
// parameters of a *method* in both directions on purpose — it is the one unsound
// assignment the language keeps for convenience — so a method that starts accepting less
// still looks compatible. The same signature written as a property with a function type
// is compared strictly, and that is what finds it. `test/fixtures/contracts` has the
// cases, and one of them fails on purpose when this step is taken out.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Where the two sides are put: inside the tree, so that `node_modules` is found above. */
const WORK = join(root, "node_modules", ".contracts");

/** A side that is one package and names no other, which is what a fixture pair is. */
const THE_ONE = ".";

const COMPILER = {
  strict: true,
  // The one that makes a function type compare its parameters strictly. Without it the
  // step that turns methods into properties would buy nothing.
  strictFunctionTypes: true,
  exactOptionalPropertyTypes: true,
  noEmit: true,
  // The `.d.ts` of the two sides are the subject here, not a library to be trusted: with
  // `skipLibCheck` an import that resolved to nothing became `any` in silence, and the
  // whole comparison said "nothing broken" while reading nothing at all.
  skipLibCheck: false,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  types: [],
};

/**
 * Turns every method into a property holding a function type, in an interface, a type
 * literal or a declared class.
 *
 * This is the whole reason the comparison finds anything about parameters. Taking it out
 * is meant to break `test/fixtures/contracts`, not to pass quietly.
 */
export function methodsAsProperties(text, fileName, { keepTheBrand = true } = {}) {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const anyType = () => ts.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);

  /**
   * A member that exists only to make a type impossible to write by hand: `#private` of a
   * declared class, and a key that is a `unique symbol`. Each build declares its own, so
   * two copies never match on it and the rest of the shape is never looked at. Taken off
   * both sides, everything else is compared; that the brand is still there at all is what
   * `packages/*api*.md` shows in its diff.
   */
  const isTheBrand = (member) => {
    if (ts.isPropertyDeclaration(member) && ts.isPrivateIdentifier(member.name)) return true;
    const name = member.name;
    return name !== undefined && ts.isComputedPropertyName(name);
  };

  const transformer = (context) => {
    const visit = (node) => {
      if (!keepTheBrand && (ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node))) {
        const kept = node.members.filter((member) => !isTheBrand(member));
        const without = ts.isInterfaceDeclaration(node)
          ? ts.factory.updateInterfaceDeclaration(
              node,
              node.modifiers,
              node.name,
              node.typeParameters,
              node.heritageClauses,
              kept,
            )
          : ts.factory.updateClassDeclaration(
              node,
              node.modifiers,
              node.name,
              node.typeParameters,
              node.heritageClauses,
              kept,
            );
        return ts.visitEachChild(without, visit, context);
      }
      const seen = ts.visitEachChild(node, visit, context);
      if (ts.isMethodSignature(seen)) {
        return ts.factory.createPropertySignature(
          seen.modifiers,
          seen.name,
          seen.questionToken,
          ts.factory.createFunctionTypeNode(
            seen.typeParameters,
            seen.parameters,
            seen.type ?? anyType(),
          ),
        );
      }
      if (ts.isMethodDeclaration(seen) && seen.body === undefined) {
        return ts.factory.createPropertyDeclaration(
          seen.modifiers,
          seen.name,
          seen.questionToken,
          ts.factory.createFunctionTypeNode(
            seen.typeParameters,
            seen.parameters,
            seen.type ?? anyType(),
          ),
          undefined,
        );
      }
      return seen;
    };
    return (file) => ts.visitNode(file, visit);
  };

  const result = ts.transform(source, [transformer]);
  const printed = ts
    .createPrinter({ newLine: ts.NewLineKind.LineFeed })
    .printFile(result.transformed[0]);
  result.dispose();
  return printed;
}

/** `@middag-io/framework` inside a copied `.d.ts` has to mean the copy beside it. */
function pointAtTheCopy(text, from, names) {
  let said = text;
  for (const [name, where] of Object.entries(names)) {
    const to = relative(from, where).split("\\").join("/");
    const path = to.startsWith(".") ? to : `./${to}`;
    said = said.split(`"${name}"`).join(`"${path}"`).split(`'${name}'`).join(`'${path}'`);
  }
  return said;
}

/** Copies the `.d.ts` of one side, with both rewritings applied. */
function layOut(fromFolder, toFolder, siblings, { asMethods = false, keepTheBrand = true } = {}) {
  mkdirSync(toFolder, { recursive: true });
  for (const name of readdirSync(fromFolder)) {
    const from = join(fromFolder, name);
    if (!name.endsWith(".d.ts")) continue;
    const text = readFileSync(from, "utf8");
    const pointed = pointAtTheCopy(text, toFolder, siblings);
    writeFileSync(
      join(toFolder, name),
      asMethods ? pointed : methodsAsProperties(pointed, name, { keepTheBrand }),
    );
  }
}

/**
 * The brand members of each type of a side: the ones that exist only to make it
 * impossible to write by hand — `#private` of a declared class, a key that is a
 * `unique symbol`.
 *
 * They are what makes two builds of the same type refuse each other, so they are taken
 * off before the shape is compared. Whether a type **has** one is a contract of its own —
 * gaining a brand takes away everybody's ability to write one — so the brands of the two
 * sides are compared here instead, by name and count.
 */
export function brandsOf(folder) {
  const found = new Map();
  for (const name of readdirSync(folder).filter((one) => one.endsWith(".d.ts"))) {
    const file = join(folder, name);
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const visit = (node) => {
      if (
        (ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node)) &&
        node.name !== undefined
      ) {
        const brands = node.members
          .filter(
            (member) =>
              (ts.isPropertyDeclaration(member) && ts.isPrivateIdentifier(member.name)) ||
              (member.name !== undefined && ts.isComputedPropertyName(member.name)),
          )
          .map((member) => member.name?.getText(source) ?? "#private")
          .sort();
        if (brands.length > 0) found.set(node.name.text, brands);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

/**
 * The names that cannot be compared across two builds, because they are not structural.
 *
 * Two of our own types are nominal on purpose: a class with a `#private` member, and an
 * interface keyed by a `unique symbol`, which is what makes a `Route` impossible to write
 * by hand. Each build declares its own symbol and its own class, so TypeScript is right to
 * say the two copies differ — and would say it for a change that broke nothing. It is a
 * limit of comparing a package with another copy of itself, not an answer about the
 * change, so these are listed by name as uncompared and never reported as a break. What
 * covers them is `packages/*api*.md`, where any change to them shows up in the diff.
 *
 * A name that only mentions one of these inherits it: a function that answers a `Route`
 * cannot be compared either.
 */
export function nominalNames(folder) {
  const files = readdirSync(folder).filter((name) => name.endsWith(".d.ts"));
  const declarations = new Map();
  const nominal = new Set();

  for (const name of files) {
    const file = join(folder, name);
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const symbols = new Set();
    // `declare const routed: unique symbol` — the key that makes a type of ours nominal.
    const findSymbols = (node) => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.type !== undefined &&
        node.type.getText(source).includes("unique symbol")
      ) {
        symbols.add(node.name.text);
      }
      ts.forEachChild(node, findSymbols);
    };
    findSymbols(source);

    const visit = (node) => {
      const named =
        (ts.isInterfaceDeclaration(node) ||
          ts.isTypeAliasDeclaration(node) ||
          ts.isClassDeclaration(node) ||
          ts.isFunctionDeclaration(node)) &&
        node.name !== undefined
          ? node.name.text
          : ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
            ? node.name.text
            : undefined;
      if (named !== undefined) {
        const text = node.getText(source);
        declarations.set(named, text);
        const hidden =
          /(^|\s)#\w|(^|\s)private\s/.test(text) ||
          [...symbols].some((one) => text.includes(`[${one}]`));
        if (hidden) nominal.add(named);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  // A name that mentions a nominal one is nominal too, as far as this can tell.
  for (let again = true; again;) {
    again = false;
    for (const [name, text] of declarations) {
      if (nominal.has(name)) continue;
      for (const one of nominal) {
        if (new RegExp(`\\b${one}\\b`).test(text)) {
          nominal.add(name);
          again = true;
          break;
        }
      }
    }
  }

  return nominal;
}

/**
 * What an exported name is, and how it can be held: `{ kind, args }`.
 *
 * `kind` says which directions are asked of it — a type is asked both, a value only the
 * one. `args` is what has to be written after its name to hold one: nothing at all, or a
 * probe type for each parameter of its own.
 *
 * A generic **function or class** needs none of that: `typeof f` keeps its parameters, and
 * TypeScript compares two generic signatures without losing what is inside them. A generic
 * **type** cannot be held without arguments, so it is given them: its own defaults when it
 * has them for all, and a probe type for each otherwise. A parameter with a constraint and
 * no default is the one shape left out — the constraint names something this file cannot,
 * and inventing a value for it would compare a type nobody has.
 */
function kindOf(declarations) {
  const first = declarations?.[0];
  if (first === undefined) return { kind: "unknown" };
  if (ts.isClassDeclaration(first) || ts.isFunctionDeclaration(first)) return { kind: "value" };
  if (ts.isVariableDeclaration(first)) return { kind: "value" };
  if (ts.isModuleDeclaration(first) || ts.isEnumDeclaration(first)) return { kind: "unknown" };
  if (!ts.isInterfaceDeclaration(first) && !ts.isTypeAliasDeclaration(first)) {
    return { kind: "unknown" };
  }
  const parameters = first.typeParameters ?? [];
  if (parameters.length === 0) return { kind: "type", args: "" };
  if (parameters.every((one) => one.default !== undefined)) return { kind: "type", args: "" };
  if (parameters.some((one) => one.constraint !== undefined)) {
    return { kind: "constrained" };
  }
  return { kind: "type", args: `<${parameters.map((_, at) => `Probe${at + 1}`).join(", ")}>` };
}

/** The exported names of one entry, with what each of them is. */
function exportsOf(entry) {
  const program = ts.createProgram([entry], COMPILER);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(entry);
  if (source === undefined) return undefined;
  const symbol = checker.getSymbolAtLocation(source);
  if (symbol === undefined) return new Map();
  // An ambient `declare const` of a `.d.ts` is listed among the exports of the module
  // although nobody can import it: the one in `route.d.ts` that holds the brand is of
  // that kind. Comparing those would read a name going away as a break of a contract
  // that nobody could ever reach.
  const reachable = (one) =>
    (one.flags & ts.SymbolFlags.Alias) !== 0 ||
    (one.declarations ?? []).some(
      (where) =>
        (ts.getCombinedModifierFlags(where) & ts.ModifierFlags.Export) !== 0 ||
        ts.isExportSpecifier(where) ||
        ts.isExportAssignment(where),
    );

  const found = new Map();
  for (const one of checker.getExportsOfModule(symbol)) {
    if (!reachable(one)) continue;
    const aliased = one.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(one) : one;
    found.set(one.name, kindOf(aliased.declarations ?? one.declarations));
  }
  return found;
}

/** The two sides are folders of ours; a reader wants to see "old" and "new", not a path. */
function plainly(said, folder) {
  const quoted = folder
    .split("\\")
    .join("/")
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return said
    .replace(new RegExp(`import\\("${quoted}/(old|new)(-plain)?/[^"]*"\\)`, "g"), "$1")
    .replace(new RegExp(`${quoted}/(old|new)(-plain)?/`, "g"), "$1/")
    .replace(/\s+/g, " ")
    .trim();
}

/** One line of the file that is compiled, and what it was asked about. */
function assignmentsOf(shared, grows, entry, where) {
  const name = `${where}${entry.replace(/\.d\.ts$/, "")}`;
  const lines = [
    `import type * as Old from "./old/${name}";`,
    `import type * as New from "./new/${name}";`,
    "",
    "// What a generic type is held at. Each one is its own shape, so that a parameter",
    "// used in one place and not the other shows up as the difference it is.",
    "interface Probe1 { readonly probe: 1 }",
    "interface Probe2 { readonly probe: 2 }",
    "interface Probe3 { readonly probe: 3 }",
    "",
  ];
  const asked = new Map();
  let at = 0;
  const say = (text, about) => {
    lines.push(text);
    if (about !== undefined) asked.set(lines.length, about);
  };

  for (const [name, kind, args] of shared) {
    at += 1;
    if (kind === "type") {
      say(`declare const n${at}: New.${name}${args};`);
      say(`declare const o${at}: Old.${name}${args};`);
      // A list that `contracts/values.json` says may grow is not asked the first
      // question: a value a MINOR adds is exactly what would fail it. The second is
      // still asked, so taking a value away is still found.
      if (!grows.has(name)) {
        // Who reads a value of this type: the new one has to serve where the old did.
        say(`export const a${at}: Old.${name}${args} = n${at};`, { name, who: "who uses it" });
      }
      // Who writes one: what they already write has to be accepted still.
      say(`export const b${at}: New.${name}${args} = o${at};`, { name, who: "who implements it" });
      continue;
    }
    say(`declare const n${at}: typeof New.${name};`);
    say(`export const a${at}: typeof Old.${name} = n${at};`, { name, who: "who calls it" });
  }

  return { text: lines.join("\n") + "\n", asked };
}

/**
 * Compares one entry of one package, old against new.
 *
 * `asMethods` leaves the methods as methods, which is how the fixtures prove that the
 * step is load-bearing: with it the parameter cases are not found.
 */
export function compareEntry({
  old: oldFolder,
  new: newFolder,
  where,
  asMethods = false,
  grows = new Set(),
  entry = "index.d.ts",
  pkg = THE_ONE,
}) {
  const folder = join(WORK, where);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });

  // A side is every package of it, because one of ours names another in its types: the
  // adapter is written against the framework, and the copy has to find the copy of the
  // same side. Reading the adapter alone left `Context` and `Logger` resolving to nothing.
  const sideOf = (given) => (typeof given === "string" ? { [THE_ONE]: given } : given);
  const oldSide = sideOf(oldFolder);
  const newSide = sideOf(newFolder);

  const lay = (side, into, options) => {
    const siblings = {};
    for (const name of Object.keys(side)) {
      if (name === THE_ONE) continue;
      siblings[`@middag-io/${name}`] = join(into, name, "index");
    }
    for (const [name, from] of Object.entries(side)) {
      layOut(from, name === THE_ONE ? into : join(into, name), siblings, options);
    }
  };

  const oldOut = join(folder, "old");
  const newOut = join(folder, "new");
  lay(oldSide, oldOut, { asMethods });
  lay(newSide, newOut, { asMethods });
  // The same two sides again, with the brands off, where the nominal types are compared.
  const oldPlain = join(folder, "old-plain");
  const newPlain = join(folder, "new-plain");
  const plainly_ = { asMethods, keepTheBrand: false };
  lay(oldSide, oldPlain, plainly_);
  lay(newSide, newPlain, plainly_);

  const within = (out) => (pkg === THE_ONE ? join(out, entry) : join(out, pkg, entry));
  const oldNames = exportsOf(within(oldOut));
  const newNames = exportsOf(within(newOut));
  if (oldNames === undefined || newNames === undefined) {
    return {
      findings: [{ name: where, who: "the whole entry", said: "its types could not be read" }],
      removed: [],
      unreadable: [],
    };
  }

  const removed = [...oldNames.keys()].filter((name) => !newNames.has(name));
  const nominal = new Set([
    ...nominalNames(pkg === THE_ONE ? oldOut : join(oldOut, pkg)),
    ...nominalNames(pkg === THE_ONE ? newOut : join(newOut, pkg)),
  ]);
  const shared = [];
  const branded = [];
  const unreadable = [];
  for (const [name, was] of oldNames) {
    if (!newNames.has(name)) continue;
    const now = newNames.get(name);
    if (nominal.has(name)) {
      branded.push([name, now.kind, now.args ?? ""]);
      continue;
    }
    if (was.kind === "constrained" || now.kind === "constrained") {
      unreadable.push({
        name,
        why: "it takes a parameter with a constraint this script cannot name",
      });
      continue;
    }
    if (was.kind === "unknown" || now.kind === "unknown") {
      unreadable.push({ name, why: "this script does not know how to hold one" });
      continue;
    }
    if (was.kind !== now.kind) {
      unreadable.push({ name, why: `it was a ${was.kind} and is now a ${now.kind}` });
      continue;
    }
    if (was.args !== now.args) {
      unreadable.push({ name, why: "it takes a different number of parameters than it did" });
      continue;
    }
    shared.push([name, now.kind, now.args ?? ""]);
  }

  const findings = [];
  const inside = pkg === THE_ONE ? "" : `${pkg}/`;
  const run = (names, where, file) => {
    const { text, asked } = assignmentsOf(names, grows, entry, inside);
    const check = join(folder, file);
    writeFileSync(
      check,
      text.split('"./old/').join(`"./${where.old}/`).split('"./new/').join(`"./${where.new}/`),
    );
    const program = ts.createProgram([check], COMPILER);
    const source = program.getSourceFile(check);
    for (const diagnostic of program.getSemanticDiagnostics(source)) {
      if (diagnostic.start === undefined || source === undefined) continue;
      const line = source.getLineAndCharacterOfPosition(diagnostic.start).line + 1;
      const about = asked.get(line);
      const said = plainly(ts.flattenDiagnosticMessageText(diagnostic.messageText, " "), folder);
      findings.push(
        about === undefined ? { name: "?", who: "somewhere", said } : { ...about, said },
      );
    }
  };
  run(shared, { old: "old", new: "new" }, "check.ts");
  if (branded.length > 0) run(branded, { old: "old-plain", new: "new-plain" }, "check-plain.ts");

  // Whether a type is impossible to write by hand is itself a contract.
  const oldBrands = brandsOf(pkg === THE_ONE ? oldOut : join(oldOut, pkg));
  const newBrands = brandsOf(pkg === THE_ONE ? newOut : join(newOut, pkg));
  for (const [name] of branded) {
    const was = (oldBrands.get(name) ?? []).join(", ");
    const now = (newBrands.get(name) ?? []).join(", ");
    if (was === now) continue;
    findings.push({
      name,
      who: was === "" ? "who implements it" : "who uses it",
      said:
        was === ""
          ? `it gained ${now}, which only this package can write, so nobody else can make one any more`
          : `it no longer carries ${was}, which was what made one impossible to write by hand`,
    });
  }

  return {
    findings,
    removed,
    unreadable,
    compared: [...shared, ...branded].map(([name]) => name),
    branded: branded.map(([name]) => name),
  };
}

/** The lists that `contracts/values.json` says may grow, by the type they are declared in. */
export function growableTypes(root) {
  let file;
  try {
    file = JSON.parse(readFileSync(join(root, "contracts", "values.json"), "utf8"));
  } catch {
    return new Set();
  }
  const grows = new Set();
  for (const [name, said] of Object.entries(file.lists ?? {})) {
    // `Effect.change` is a list inside a type: the type it sits in is what is compared.
    if (said?.grows === true) grows.add(name.split(".")[0]);
  }
  return grows;
}

/**
 * A package the registry has never heard of. It is not a break, and it is not a silence
 * either: it is written in the output, and counted in the summary.
 */
export const NEVER_PUBLISHED = Symbol("never published");

/**
 * Whether `npm view` failed because the registry has no such package, and not because it
 * could not be read.
 *
 * With `--json`, npm writes the failure on stdout as `{ error: { code } }`. Only `E404`
 * means there is nothing there. Anything else — no network, a proxy, a token that expired —
 * is a registry that was not read, and the caller fails closed on it: a comparison that
 * quietly falls back when the far side is unreachable is a guard that says yes for the one
 * reason nobody checks.
 */
export function notOnTheRegistry(asked) {
  let said;
  try {
    said = JSON.parse(asked.stdout);
  } catch {
    return false;
  }
  return said?.error?.code === "E404";
}

/**
 * The side already published, or the one written down.
 *
 * Until a version of a package is on npm there is nothing released to compare against, so
 * `test/fixtures/contracts/base` holds the types this repository starts from. The day the
 * first version is published the npm side takes over on its own, and the fixture becomes
 * the history of where it began.
 *
 * A package added later, in a release of its own, has neither: nobody has it, so nobody can
 * be broken by it. That answers `NEVER_PUBLISHED`, which is not a break. Seeding a fixture
 * from the working tree would be worse than saying nothing, because it compares the code
 * with itself and reports that nothing changed — see `test/fixtures/contracts/base/README.md`.
 */
function sideAlreadyOut(name, folder, temp) {
  const asked = spawnSync("npm", ["view", name, "version", "--json"], { encoding: "utf8" });
  if (asked.status !== 0 || asked.stdout.trim() === "") {
    if (!notOnTheRegistry(asked)) return undefined;
    const base = join(root, "test", "fixtures", "contracts", "base", folder);
    if (!existsSync(base)) return NEVER_PUBLISHED;
    return { folder: base, from: "test/fixtures/contracts/base" };
  }
  const version = JSON.parse(asked.stdout);
  const latest = Array.isArray(version) ? version[version.length - 1] : version;
  const into = join(temp, folder);
  mkdirSync(into, { recursive: true });
  const packed = spawnSync(
    "npm",
    ["pack", `${name}@${latest}`, "--pack-destination", into, "--json"],
    {
      encoding: "utf8",
    },
  );
  if (packed.status !== 0) return undefined;
  const [made] = JSON.parse(packed.stdout);
  const out = spawnSync("tar", ["-xzf", join(into, made.filename), "-C", into], {
    encoding: "utf8",
  });
  if (out.status !== 0) return undefined;
  return { folder: join(into, "package", "dist"), from: `npm ${name}@${latest}` };
}

/** Every package, with the entries of its `exports` and the file of types each names. */
function published(root) {
  const found = [];
  for (const folder of readdirSync(join(root, "packages"))) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(join(root, "packages", folder, "package.json"), "utf8"));
    } catch {
      continue;
    }
    const entries = [];
    for (const [entry, what] of Object.entries(manifest.exports ?? {})) {
      const types = typeof what === "string" ? undefined : what?.types;
      entries.push({ entry, file: typeof types === "string" ? types.split("/").pop() : undefined });
    }
    found.push({ name: manifest.name, folder, entries });
  }
  return found;
}

function report(out, { name, entry, from, result }) {
  const where = `${name} ${entry}`;
  out.write(`\n== ${where}, against ${from} ==\n`);
  for (const gone of result.removed) {
    out.write(`  BREAK  ${gone}: it was exported and is not any more\n`);
  }
  for (const finding of result.findings) {
    out.write(`  BREAK  ${finding.name}, for ${finding.who}: ${finding.said}\n`);
  }
  for (const one of result.unreadable) {
    out.write(`  unread ${one.name}: ${one.why}\n`);
  }
  if (result.removed.length + result.findings.length === 0) {
    out.write(
      result.unreadable.length === 0
        ? "  nothing broken\n"
        : "  nothing broken, of what could be read\n",
    );
  }
  out.write(`  ${result.compared.length} compared, ${result.unreadable.length} not\n`);
  return result.removed.length + result.findings.length;
}

const calledDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (calledDirectly) {
  const temp = mkdtempSync(join(tmpdir(), "contracts-"));
  const grows = growableTypes(root);
  const all = published(root);
  let breaks = 0;
  let unread = 0;
  const unpublished = [];
  try {
    // Both sides whole, every package of each: one of ours names another in its types.
    const sides = { old: {}, new: {} };
    const from = [];
    for (const one of all) {
      const already = sideAlreadyOut(one.name, one.folder, temp);
      if (already === NEVER_PUBLISHED) {
        process.stdout.write(
          `\n== ${one.name} ==\n  the registry has no such package, so nobody can be broken by it yet\n`,
        );
        unpublished.push(one.name);
        continue;
      }
      if (already === undefined) {
        process.stderr.write(`\n== ${one.name} ==\n  there is nothing to compare against\n`);
        breaks += 1;
        continue;
      }
      sides.old[one.folder] = already.folder;
      sides.new[one.folder] = join(root, "packages", one.folder, "dist");
      from.push(already.from);
    }

    for (const one of all) {
      if (sides.old[one.folder] === undefined) continue;
      for (const { entry, file } of one.entries) {
        if (file === undefined) {
          process.stderr.write(
            `\n== ${one.name} ${entry} ==\n  the entry of exports names no types\n`,
          );
          breaks += 1;
          continue;
        }
        const result = compareEntry({
          old: sides.old,
          new: sides.new,
          where: `${one.folder}${entry.replace(/[^a-z0-9]+/gi, "-")}`,
          entry: file,
          pkg: one.folder,
          grows,
        });
        breaks += report(process.stdout, {
          name: one.name,
          entry,
          from: [...new Set(from)].join(" and "),
          result,
        });
        unread += result.unreadable.length;
      }
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }

  if (unread > 0) {
    process.stdout.write(
      `\n${unread} type(s) could not be compared, and are listed above by name. That is what they are: ` +
        "a type nobody looked at. It is said here so that it is read, not so that it is ignored.\n",
    );
  }
  if (unpublished.length > 0) {
    process.stdout.write(
      `\n${unpublished.length} package(s) are on no registry and were not compared: ` +
        `${unpublished.join(", ")}. The first version of one of them is a break of nothing, ` +
        "and from the day it is published this check reads it like the others.\n",
    );
  }
  if (breaks > 0) {
    process.stderr.write(
      `\n${breaks} break(s) of the public contract. A break on purpose passes with the label ` +
        "`breaking` on the pull request and an entry in `UPGRADING.md`, with the code before and after.\n",
    );
    process.exit(1);
  }
  process.stdout.write("\nthe public contract still holds\n");
}
