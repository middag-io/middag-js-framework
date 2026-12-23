/**
 * The part of the proof where a slip costs the most: it is given the administrator of a
 * database and a token of an account, and it must never write either of them anywhere.
 */
import { expect, test } from "vitest";
import {
  HIDDEN,
  bytesOf,
  hidden,
  missingSaid,
  neededFor,
  tooShortSaid,
  settingsFrom,
  withoutSecrets,
  writing,
  // @ts-expect-error -- the program is JavaScript and has no types of its own.
} from "../program/secrets.mjs";

type Needed = { name: string; says: string; secret: boolean; where: string };
type Settings = { values: Record<string, unknown>; missing: Needed[]; tooShort: Needed[] };

const whole: Record<string, string> = {
  PROOF_PREFIX: "proof27a",
  PROOF_KEY: "a-key-nobody-may-see",
  PROOF_CLOUDFLARE_ACCOUNT: "an-account",
  PROOF_CLOUDFLARE_TOKEN: "a-token-nobody-may-see",
  PROOF_DATABASE_OWNER_URL: "postgres://owner:a-password@a-host/a-database",
};

test("nothing has a value by default, and what is missing is said by name", () => {
  const { values, missing } = settingsFrom({}, "cloud") as Settings;

  expect(values).toEqual({});
  expect(missing.map((one) => one.name)).toEqual(
    (neededFor("cloud") as Needed[]).map((one) => one.name),
  );
  for (const needed of missing) expect(missingSaid(missing).join("\n")).toContain(needed.says);
});

test("a run in the local runtime is not asked for an account of a provider", () => {
  // Asking for a token where it is not used is how a real one ends up in a place nobody
  // is watching.
  const names = (neededFor("local") as Needed[]).map((one) => one.name);

  expect(names).toContain("PROOF_DATABASE_OWNER_URL");
  expect(names).not.toContain("PROOF_CLOUDFLARE_TOKEN");
  expect(names).not.toContain("PROOF_CLOUDFLARE_ACCOUNT");
  expect(settingsFrom(whole, "local").missing).toEqual([]);
});

test("a variable set to nothing is missing, and is not a value", () => {
  // A secret a pipeline forgot to pass is an empty string, never an absent name.
  const { values, missing } = settingsFrom(
    { ...whole, PROOF_CLOUDFLARE_TOKEN: "" },
    "cloud",
  ) as Settings;

  expect(missing.map((one) => one.name)).toEqual(["PROOF_CLOUDFLARE_TOKEN"]);
  expect(values["PROOF_CLOUDFLARE_TOKEN"]).toBeUndefined();
});

test("a credential is a box that answers the mark, however it is written", () => {
  const { values } = settingsFrom(whole) as Settings;
  const token = values["PROOF_CLOUDFLARE_TOKEN"] as { reveal(): string };

  expect(`${token}`).toBe(HIDDEN);
  expect(JSON.stringify({ token })).toBe(`{"token":"${HIDDEN}"}`);
  expect(JSON.stringify(values)).not.toContain(whole["PROOF_CLOUDFLARE_TOKEN"]);
  // The one way to the bytes, called where the value is used and nowhere else.
  expect(token.reveal()).toBe(whole["PROOF_CLOUDFLARE_TOKEN"]);
});

test("what is not a credential is not hidden, so a report can say which account it was", () => {
  const { values } = settingsFrom(whole) as Settings;

  expect(values["PROOF_CLOUDFLARE_ACCOUNT"]).toBe("an-account");
  expect(values["PROOF_PREFIX"]).toBe("proof27a");
});

test("a line that carries a credential is written with the mark, and leaves a finding", () => {
  const { values } = settingsFrom(whole) as Settings;
  const lines: string[] = [];
  const console = writing(
    { out: (line: string) => lines.push(line), err: (line: string) => lines.push(`! ${line}`) },
    bytesOf(values),
  ) as { out(line: string): void; err(line: string): void; findings: string[] };

  console.out(`connected to ${whole["PROOF_DATABASE_OWNER_URL"]}`);
  console.err(`the token ${whole["PROOF_CLOUDFLARE_TOKEN"]} was refused`);

  expect(lines).toEqual([`connected to ${HIDDEN}`, `! the token ${HIDDEN} was refused`]);
  expect(console.findings).toHaveLength(2);
  expect(console.findings[0]).toContain("the output");
  expect(console.findings[1]).toContain("the error output");
});

test("a line that carries no credential goes out as it was written", () => {
  // Without this, hiding everything would pass the test above.
  const { values } = settingsFrom(whole) as Settings;
  const lines: string[] = [];
  const console = writing(
    { out: (line: string) => lines.push(line), err: () => undefined },
    bytesOf(values),
  ) as { out(line: string): void; findings: string[] };

  console.out("proof27a_notes was made");

  expect(lines).toEqual(["proof27a_notes was made"]);
  expect(console.findings).toEqual([]);
});

test("a credential inside a longer text is taken out of it, wherever it is", () => {
  const secrets = ["a-password", "a-token"];
  const { written, carried } = withoutSecrets(
    "host=a-host password=a-password retry with a-token twice: a-token",
    secrets,
  ) as { written: string; carried: boolean };

  expect(carried).toBe(true);
  expect(written).toBe(`host=a-host password=${HIDDEN} retry with ${HIDDEN} twice: ${HIDDEN}`);
});

test("the bytes of a run are the credentials and nothing else", () => {
  const { values } = settingsFrom(whole) as Settings;

  expect(bytesOf(values).sort()).toEqual(
    [whole["PROOF_CLOUDFLARE_TOKEN"], whole["PROOF_DATABASE_OWNER_URL"], whole["PROOF_KEY"]].sort(),
  );
  // The account is in the report on purpose, so it may not be in this list.
  expect(bytesOf(values)).not.toContain("an-account");
});

test("a box that was never given a value hides nothing and says so", () => {
  expect(bytesOf({ nothing: hidden("") })).toEqual([]);
});

test("a credential too short to be one is refused where it is read", () => {
  // Measured, and it is why this rule is here: a run given `PROOF_KEY=k` wrote
  // `up ma<hidden>es nothing`, because every `k` of every line was the credential. The
  // guard turned the output into nonsense and said a line carried a secret that was not
  // in it.
  const { values, tooShort, missing } = settingsFrom(
    { ...whole, PROOF_KEY: "k" },
    "local",
  ) as Settings;

  expect(tooShort.map((one) => one.name)).toEqual(["PROOF_KEY"]);
  expect(missing).toEqual([]);
  expect(values["PROOF_KEY"]).toBeUndefined();
  expect(tooShortSaid(tooShort).join("\n")).toContain("PROOF_KEY");
});

test("the guard looks for nothing shorter than a credential may be", () => {
  // Defence of the same thing from the other side: a provider that hands back a short
  // token must not turn every line into holes.
  expect(bytesOf({ short: hidden("abc") })).toEqual([]);
  expect(bytesOf({ long: hidden("a-credential-long-enough") })).toEqual([
    "a-credential-long-enough",
  ]);
});
