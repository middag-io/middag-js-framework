/**
 * The credentials of the proof, and the one rule about them: a credential is read from
 * the environment, and never written — not into a file, not into a line of output, not
 * into the report that `middag-io/middag-js-framework#27` asks to be pasted into the
 * issue.
 *
 * The rule is not kept by remembering it. A credential is held in a box whose
 * `toString`, `toJSON` and `inspect` all answer `<hidden>`, so the ways a value usually
 * reaches a line by accident — a template literal, `JSON.stringify`, `console.log` of
 * the object around it — give the mark and not the value. `reveal()` is the one way
 * out, and it is called where the value is used and nowhere else.
 *
 * The box alone is not the guard, because a program that calls `reveal()` into a line
 * is a program that printed a credential. `writing()` is the other half: every line the
 * program writes passes through it, and a line that carries the bytes of a credential is
 * refused — the mark goes out instead, and the run is left with a finding that makes it
 * fail. One of them is the rule, the other one is the proof that the rule held.
 */
import { inspect } from "node:util";

/** What is written where a credential would have been. */
export const HIDDEN = "<hidden>";

/**
 * The shortest a credential may be, and the shortest this guard will look for in a line.
 *
 * Both halves of that sentence were learned the same way. A run given `PROOF_KEY=k`
 * wrote `up ma<hidden>es nothing`, because every `k` of every line is the credential:
 * the guard turned the output into nonsense and raised a finding about a line that
 * carried nothing. A credential that short is not a credential anyway, so it is refused
 * where it is read, and the guard ignores anything shorter than this if one ever reaches
 * it from a provider.
 */
export const SHORTEST = 12;

/**
 * What the proof needs to be given. Nothing here has a value by default: a proof that
 * ran against a database somebody forgot they were pointing at is not a proof, and the
 * address of the last one is the easiest default to write by mistake.
 *
 * `where` says which run needs it. A run in the local runtime needs no account of a
 * provider, and asking for one would teach whoever runs it to put a real token where it
 * is not used — which is how a token ends up in a place nobody is watching.
 */
export const NEEDED = [
  {
    name: "PROOF_PREFIX",
    says: "the one prefix that every name this program makes starts with",
    secret: false,
    where: "both",
  },
  {
    name: "PROOF_KEY",
    says: "the key that closes every route of the Worker, which both `up` and `test` read",
    secret: true,
    where: "both",
  },
  {
    name: "PROOF_DATABASE_ADMIN_URL",
    says:
      "the address of a server of Postgres where this run may make a database, as somebody " +
      "who may make one and make users",
    secret: true,
    where: "both",
  },
  {
    name: "PROOF_CLOUDFLARE_ACCOUNT",
    says: "the account of Cloudflare the Hyperdrive configurations are made in",
    secret: false,
    where: "cloud",
  },
  {
    name: "PROOF_CLOUDFLARE_TOKEN",
    says: "a token of that account, with Hyperdrive and Workers",
    secret: true,
    where: "cloud",
  },
];

/** What a run in one place has to be given. */
export function neededFor(where) {
  return NEEDED.filter((needed) => needed.where === "both" || needed.where === where);
}

/**
 * A value that is never written. `reveal()` is the only way to the bytes, and the three
 * ways a value reaches a line by accident all give the mark.
 */
export function hidden(value) {
  const box = {
    reveal: () => value,
    toString: () => HIDDEN,
    toJSON: () => HIDDEN,
    [inspect.custom]: () => HIDDEN,
  };
  return box;
}

/** Whether a value is one of the boxes above. */
export function isHidden(value) {
  return typeof value === "object" && value !== null && typeof value.reveal === "function";
}

/**
 * What the environment gave, and what it did not.
 *
 * An empty string is missing: a variable set to nothing in a pipeline is the shape a
 * forgotten secret takes, and reading it as a value gives the worst of the two answers —
 * a run that goes on with an address of nothing.
 */
export function settingsFrom(environment, where = "cloud") {
  const values = {};
  const missing = [];
  const tooShort = [];
  for (const needed of neededFor(where)) {
    const given = environment[needed.name];
    if (given === undefined || given === "") {
      missing.push(needed);
      continue;
    }
    if (needed.secret && given.length < SHORTEST) {
      tooShort.push(needed);
      continue;
    }
    values[needed.name] = needed.secret ? hidden(given) : given;
  }
  return { values, missing, tooShort };
}

/** The lines that say what is missing, for a person who has to go and set it. */
export function missingSaid(missing) {
  return [
    "This program is given everything it needs by the environment, and has no value of",
    "its own for any of them. What is missing:",
    ...missing.map((needed) => `  ${needed.name} — ${needed.says}`),
  ];
}

/** The lines about a credential too short to be one. */
export function tooShortSaid(tooShort) {
  return [
    `A credential of fewer than ${SHORTEST} characters is refused, and these are:`,
    ...tooShort.map((needed) => `  ${needed.name} — ${needed.says}`),
    "It is not a credential worth having, and the guard that keeps one out of the output",
    "cannot tell three letters from the words of an ordinary line.",
  ];
}

/** The bytes of every credential of a run, which no line and no file may carry. */
export function bytesOf(values) {
  return Object.values(values)
    .filter((value) => isHidden(value))
    .map((value) => value.reveal())
    .filter((value) => typeof value === "string" && value.length >= SHORTEST);
}

/**
 * The same text with every credential in it replaced by the mark, and whether any was
 * there. Both halves are answered, because taking the value out is what keeps it from
 * being read, and saying that it was there is what makes the run fail.
 */
export function withoutSecrets(text, secrets) {
  let written = text;
  let carried = false;
  for (const secret of secrets) {
    if (!written.includes(secret)) continue;
    carried = true;
    written = written.split(secret).join(HIDDEN);
  }
  return { written, carried };
}

/**
 * Everything the program writes goes through this. A line that carries a credential is
 * written with the mark in its place, and the finding is kept: a run that printed one is
 * a run that failed, whatever else it did.
 */
export function writing(console, secrets) {
  const findings = [];
  const guarded = (write, where) => (line) => {
    const { written, carried } = withoutSecrets(String(line), secrets);
    if (carried) findings.push(`a credential was about to be written to ${where}`);
    write(written);
  };
  return {
    out: guarded(console.out, "the output"),
    err: guarded(console.err, "the error output"),
    findings,
  };
}
