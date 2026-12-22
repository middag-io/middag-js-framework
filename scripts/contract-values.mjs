// The values of the contract that are not types: the error codes a caller matches on, and
// the lists that a `switch` is written against. `contracts/values.json` holds them, and
// `test/contracts-values.node.test.ts` is what makes the file and the code agree.
//
// A value here is as much a contract as a type. A script that reads `code === "not_found"`
// breaks when the code is renamed, and no type would have said a word.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";

/** Every `.ts` of a folder, deepest first order not mattering. */
function sourcesOf(folder) {
  const found = [];
  for (const name of readdirSync(folder)) {
    const full = join(folder, name);
    if (statSync(full).isDirectory()) found.push(...sourcesOf(full));
    else if (name.endsWith(".ts") && !name.endsWith(".d.ts")) found.push(full);
  }
  return found;
}

function textOf(node) {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
    ? node.text
    : undefined;
}

/**
 * The error codes the code names, and the places where it names one in a shape this
 * script cannot read.
 *
 * A code is **named** where a text is written down: `code: "not_found"`, a `const code =
 * "..."`, the first argument of a call to a function of the same file whose first
 * parameter is called `code`, and either branch of a `?:`, a `||` or a `??` inside one of
 * those. A code is **carried**, and names nothing new, where the value comes from
 * somewhere else — `error.code`, `this.code`, a parameter, the answer of a call. Those are
 * the same code travelling, and counting them would say nothing.
 *
 * What is neither is **unreadable**, and the test fails on it by name: a code behind a
 * constant of another file, or a text built at run time, is a code this script would pass
 * over, and a value passed over is a contract with no guard.
 */
export function codesOfTheCode(root) {
  const codes = new Set();
  const unreadable = [];

  for (const folder of readdirSync(join(root, "packages"))) {
    const src = join(root, "packages", folder, "src");
    let sources;
    try {
      sources = sourcesOf(src);
    } catch {
      continue;
    }
    for (const file of sources) {
      read(file, relative(root, file).split(sep).join("/"), codes, unreadable);
    }
  }

  return { codes: [...codes].sort(), unreadable };
}

function read(file, where, codes, unreadable) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );

  /** The functions of this file whose first parameter is a code. */
  const byCode = new Set();
  /** `const X = "a text"` of this file: a name that stands for a text. */
  const texts = new Map();
  /** Every name this file declares, so that one it does not declare is read as hidden. */
  const ours = new Set();

  const look = (node) => {
    if (ts.isParameter(node) && ts.isIdentifier(node.name)) ours.add(node.name.text);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      ours.add(node.name.text);
      const said = node.initializer === undefined ? undefined : textOf(node.initializer);
      if (said !== undefined) texts.set(node.name.text, said);
    }
    if (ts.isFunctionDeclaration(node) && node.name !== undefined) ours.add(node.name.text);
    const first = node.parameters?.[0];
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isArrowFunction(node) ||
        ts.isFunctionExpression(node)) &&
      first !== undefined &&
      ts.isIdentifier(first.name) &&
      first.name.text === "code"
    ) {
      const named = ts.isFunctionDeclaration(node)
        ? node.name?.text
        : ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)
          ? node.parent.name.text
          : undefined;
      if (named !== undefined) byCode.add(named);
    }
    ts.forEachChild(node, look);
  };
  look(source);

  /** What one expression in a code position names: texts, or nothing, or nothing readable. */
  const namedIn = (node) => {
    const said = textOf(node);
    if (said !== undefined) return { named: [said], readable: true };
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node)
    ) {
      return namedIn(node.expression);
    }
    if (ts.isConditionalExpression(node)) {
      return both(namedIn(node.whenTrue), namedIn(node.whenFalse));
    }
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      return both(namedIn(node.left), namedIn(node.right));
    }
    // The same code travelling, not a new one.
    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node) ||
      ts.isCallExpression(node) ||
      ts.isAwaitExpression(node)
    ) {
      return { named: [], readable: true };
    }
    if (ts.isIdentifier(node)) {
      if (texts.has(node.text)) return { named: [texts.get(node.text)], readable: true };
      // A name of this file that holds no text is a value being carried.
      return { named: [], readable: ours.has(node.text) };
    }
    return { named: [], readable: false };
  };
  const both = (a, b) => ({ named: [...a.named, ...b.named], readable: a.readable && b.readable });

  const line = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const take = (node, expression, what) => {
    const found = namedIn(expression);
    for (const said of found.named) codes.add(said);
    if (!found.readable) unreadable.push({ where, line: line(node), what });
  };

  const visit = (node) => {
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === "code") {
      take(node, node.initializer, "code:");
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "code" &&
      node.initializer !== undefined
    ) {
      take(node, node.initializer, "const code");
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      byCode.has(node.expression.text)
    ) {
      const first = node.arguments[0];
      if (first === undefined)
        unreadable.push({ where, line: line(node), what: `${node.expression.text}()` });
      else take(node, first, `${node.expression.text}(...)`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

/** The members of a union written in a built `.d.ts`, by the name it is declared under. */
export function listOfTheCode(file, typeName, member) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  let found;
  const members = (type) =>
    type !== undefined && ts.isUnionTypeNode(type)
      ? type.types.map((one) => (ts.isLiteralTypeNode(one) ? textOf(one.literal) : undefined))
      : undefined;
  const visit = (node) => {
    if (member === undefined && ts.isTypeAliasDeclaration(node) && node.name.text === typeName) {
      found = members(node.type);
    }
    if (member !== undefined && ts.isInterfaceDeclaration(node) && node.name.text === typeName) {
      for (const one of node.members) {
        if (ts.isPropertySignature(one) && one.name.getText(source) === member)
          found = members(one.type);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found?.includes(undefined) ? undefined : found;
}

/** Everything `contracts/values.json` is compared against, read from the code. */
export function valuesOfTheCode(root) {
  const dist = join(root, "packages", "framework", "dist");
  return {
    lists: {
      ErrorKind: listOfTheCode(join(dist, "errors.d.ts"), "ErrorKind"),
      Outcome: listOfTheCode(join(dist, "errors.d.ts"), "Outcome"),
      "Effect.change": listOfTheCode(join(dist, "errors.d.ts"), "Effect", "change"),
      Origin: listOfTheCode(join(dist, "context.d.ts"), "Origin"),
    },
    ...codesOfTheCode(root),
  };
}
