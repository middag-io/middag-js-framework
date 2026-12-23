/**
 * The program from the outside: what it is given, what it leaves with, and the one rule
 * that matters most — a credential never reaches a line, and a run that tried to write
 * one fails whatever else it did.
 */
import { expect, test } from "vitest";
// @ts-expect-error -- the program is JavaScript and has no types of its own.
import { main, placeFor } from "../program/main.mjs";

type Said = { out: string[]; err: string[] };

function writing(): { console: { out(line: string): void; err(line: string): void }; said: Said } {
  const said: Said = { out: [], err: [] };
  return {
    console: {
      out: (line: string) => said.out.push(line),
      err: (line: string) => said.err.push(line),
    },
    said,
  };
}

const whole = {
  PROOF_PREFIX: "proof27a",
  PROOF_KEY: "a-key-long-enough-to-be-one",
  PROOF_DATABASE_OWNER_URL: "postgres://owner:a-password-of-a-database@a-host/a-database",
  PROOF_PORT: "41234",
};

/** A place that answers everything the steps ask, and remembers what it was asked. */
function placeThat(options: { says?: (line: string) => void; where?: string } = {}) {
  const asked: string[] = [];
  return () => ({
    where: options.where ?? "local",
    whatIsThere: () => Promise.resolve([]),
    make: (prefix: string) => Promise.resolve([`${prefix}_notes`]),
    start: () => {
      options.says?.("started");
      return Promise.resolve();
    },
    ask: (path: string) => {
      asked.push(path);
      if (path === "/suites") {
        return Promise.resolve({
          status: 200,
          body: { seen: [{ name: "a case", held: true, says: "it held" }] },
        });
      }
      return Promise.resolve({ status: 204 });
    },
    numbers: () => Promise.resolve({ old: 0, reads: 0, connections: 1, requests: 1 }),
    measurements: () => Promise.resolve([{ name: "a route", count: 1, median: 1, p95: 1 }]),
    remove: () => Promise.resolve(),
    otherConfigurations: () => Promise.resolve([]),
    stop: () => Promise.resolve(),
    asked,
  });
}

test("no step at all is the usage, and a code that is neither green nor a failure", async () => {
  const { console, said } = writing();

  expect(await main([], console, whole, "/nowhere", placeThat())).toBe(2);
  expect(said.err.join("\n")).toContain("proof-hyperdrive <step>");
});

test("a step nobody has heard of is the usage too", async () => {
  const { console, said } = writing();

  expect(await main(["sideways"], console, whole, "/nowhere", placeThat())).toBe(2);
  expect(said.err.join("\n")).toContain("proof-hyperdrive <step>");
});

test("an option nobody has heard of is refused, and says which", async () => {
  const { console, said } = writing();

  expect(await main(["--sideways"], console, whole, "/nowhere", placeThat())).toBe(2);
  expect(said.err[0]).toContain("sideways");
});

test("what is missing is said by name, and nothing is run", async () => {
  const { console, said } = writing();
  let started = false;

  const left = await main(
    ["whole"],
    console,
    { PROOF_PREFIX: "proof27a" },
    "/nowhere",
    placeThat({ says: () => (started = true) }),
  );

  expect(left).toBe(2);
  expect(said.err.join("\n")).toContain("PROOF_KEY");
  expect(said.err.join("\n")).toContain("PROOF_DATABASE_OWNER_URL");
  expect(started).toBe(false);
});

test("a run in the local runtime goes through the four steps and leaves with 0", async () => {
  const { console, said } = writing();

  expect(await main(["whole"], console, whole, "/nowhere", placeThat())).toBe(0);
  expect(said.out).toContain("made proof27a_notes");
  expect(said.out.at(-1)).toBe("nothing is left with the prefix proof27a");
  expect(said.out.some((line) => line.includes("verdict: not proved here"))).toBe(true);
});

test("a step that writes a credential fails the run, and the credential is not in the line", async () => {
  const { console, said } = writing();
  const password = whole.PROOF_DATABASE_OWNER_URL;

  const left = await main(
    ["whole"],
    console,
    whole,
    "/nowhere",
    ({ console: guarded }: { console: { out(line: string): void } }) => {
      const place = placeThat()();
      return {
        ...place,
        make: (prefix: string) => {
          // The slip this guard is for: a line of the program built from the address.
          guarded.out(`made ${prefix}_notes in ${password}`);
          return Promise.resolve([`${prefix}_notes`]);
        },
      };
    },
  );

  expect(left).toBe(1);
  expect(said.out.join("\n")).not.toContain(password);
  expect(said.out.join("\n")).toContain("<hidden>");
  expect(said.err.join("\n")).toContain("a credential was about to be written");
});

test("a place that throws is the run failing, and not a run that says nothing", async () => {
  const { console, said } = writing();

  const left = await main(["whole"], console, whole, "/nowhere", () => ({
    where: "local",
    whatIsThere: () => Promise.reject(new Error("the database refused the connection")),
    stop: () => Promise.resolve(),
  }));

  expect(left).toBe(1);
  expect(said.err.join("\n")).toContain("refused the connection");
});

test("the cloud is not written yet, and says so instead of pretending", async () => {
  // The run that needs an account of a provider is the run a maintainer approves the
  // resources of. Until then this is the honest answer.
  expect(() =>
    placeFor({ where: "cloud", root: "/nowhere", settings: {}, ports: {}, console: {} }),
  ).toThrow(/not written yet/);
});
