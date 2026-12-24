/**
 * The program from the outside: what it is given, what it leaves with, and the one rule
 * that matters most — a credential never reaches a line, and a run that tried to write
 * one fails whatever else it did.
 */
import { expect, test } from "vitest";
// @ts-expect-error -- the program is JavaScript and has no types of its own.
import { different, main, placeFor } from "../program/main.mjs";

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
  PROOF_DATABASE_ADMIN_URL: "postgres://owner:a-password-of-a-database@a-host/a-database",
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
  expect(said.err.join("\n")).toContain("PROOF_DATABASE_ADMIN_URL");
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
  const password = whole.PROOF_DATABASE_ADMIN_URL;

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

test("two runs of `test` that saw the same thing are the same run", () => {
  const first = [
    { name: "a case", held: true, says: "22 ms" },
    { name: "another", held: false, says: "not answered here: no cache" },
  ];
  const second = [
    { name: "a case", held: true, says: "25 ms" },
    { name: "another", held: false, says: "not answered here: no cache" },
  ];

  // What it says may change — a time is said in milliseconds — and that is not a case
  // answering differently.
  expect(different(first, second)).toEqual([]);
});

test("a case that held once and not twice is what the second run is for", () => {
  const changed = different(
    [{ name: "a case", held: true, says: "it did" }],
    [{ name: "a case", held: false, says: "it did not" }],
  ) as string[];

  expect(changed).toHaveLength(1);
  expect(changed[0]).toContain("held, then did not");
});

test("a case that only one of the two runs looked at is a change as well", () => {
  // A run that left something behind can also make the next one look at more, or less.
  expect(different([{ name: "one", held: true, says: "" }], []) as string[]).toEqual([
    "one — the second run did not look at it",
  ]);
  expect(different([], [{ name: "two", held: true, says: "" }]) as string[]).toEqual([
    "two — only the second run looked at it",
  ]);
});

test("`whole` runs the questions twice, and says so", async () => {
  const { console, said } = writing();

  expect(await main(["whole"], console, whole, "/nowhere", placeThat())).toBe(0);
  expect(said.out.some((line) => line.includes("test run twice: the same"))).toBe(true);
});

test("a run whose answers move between the two tries fails, and names what moved", async () => {
  // A case that leaves something behind is the defect this looks for: the tables did not
  // start from the same data the second time.
  const { console, said } = writing();
  let asked = 0;

  const left = await main(["whole"], console, whole, "/nowhere", () => ({
    ...placeThat()(),
    ask: (path: string) => {
      if (path !== "/suites") return Promise.resolve({ status: 204 });
      asked += 1;
      return Promise.resolve({
        status: 200,
        body: { seen: [{ name: "a case", held: asked === 1, says: "it depends" }] },
      });
    },
  }));

  expect(left).toBe(1);
  expect(said.err.join("\n")).toContain(
    "the second run of test did not see what the first one saw",
  );
  expect(said.err.join("\n")).toContain("held, then did not");
});
