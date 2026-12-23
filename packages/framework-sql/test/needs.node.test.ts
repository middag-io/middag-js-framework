/**
 * What happens when a database is not there, which is half of what the suite promises:
 * `npm run check` passes on a machine without one and says what did not run, and CI
 * fails instead, because there the job gives the address.
 */
import { afterEach, describe, expect, test } from "vitest";
import {
  addressOf,
  coverageFloor,
  missing,
  noticeOf,
  saidToTheWorker,
  tellWhatIsMissing,
  verdictOn,
  whyItFailed,
} from "./support/needs.js";
import type { Needs } from "./support/needs.js";

const POSTGRES: Needs = {
  variable: "TEST_SOMETHING_URL",
  says: "HAS_SOMETHING",
  files: ["packages/framework-sql/test/one.workers.test.ts"],
};
const OTHER: Needs = {
  variable: "TEST_OTHER_URL",
  says: "HAS_OTHER",
  files: ["packages/framework-sql/test/two.node.test.ts"],
};

const was = { ...process.env };

afterEach(() => {
  for (const name of [POSTGRES.variable, OTHER.variable]) {
    if (was[name] === undefined) delete process.env[name];
    else process.env[name] = was[name];
  }
});

test("an address that is not set, and one that is empty, are both missing", () => {
  delete process.env[POSTGRES.variable];
  expect(addressOf(POSTGRES.variable)).toBeUndefined();
  process.env[POSTGRES.variable] = "";
  expect(addressOf(POSTGRES.variable)).toBeUndefined();
  process.env[POSTGRES.variable] = "postgres://one@127.0.0.1:5432/two";
  expect(addressOf(POSTGRES.variable)).toBe("postgres://one@127.0.0.1:5432/two");
});

test("only the rows whose address is gone are missing", () => {
  process.env[POSTGRES.variable] = "postgres://one@127.0.0.1:5432/two";
  delete process.env[OTHER.variable];
  expect(missing([POSTGRES, OTHER])).toEqual([OTHER]);
});

test("what is missing is said by the name of each file", () => {
  expect(noticeOf([POSTGRES, OTHER])).toBe(
    "no TEST_SOMETHING_URL, TEST_OTHER_URL, so these are skipped: " +
      "packages/framework-sql/test/one.workers.test.ts, packages/framework-sql/test/two.node.test.ts",
  );
});

test("nothing missing is nothing to say", () => {
  expect(noticeOf([])).toBeUndefined();
});

test("a file with no address skips, and in CI it fails", () => {
  expect(verdictOn(true, false)).toBe("run");
  expect(verdictOn(true, true)).toBe("run");
  expect(verdictOn(false, false)).toBe("skip");
  expect(verdictOn(false, true)).toBe("fail");
});

test("the reason a run in CI failed names the variable", () => {
  expect(whyItFailed("TEST_OTHER_URL")).toContain("TEST_OTHER_URL");
  expect(whyItFailed("TEST_OTHER_URL")).toContain("never a reason to skip");
});

test("the Workers runtime is told one flag for each row", () => {
  process.env[POSTGRES.variable] = "postgres://one@127.0.0.1:5432/two";
  delete process.env[OTHER.variable];
  expect(saidToTheWorker([POSTGRES, OTHER])).toEqual({
    HAS_SOMETHING: true,
    HAS_OTHER: false,
    IN_CI: process.env["CI"] === "true",
  });
});

test("what is missing is said out loud, once, and nothing is said when it is there", () => {
  delete process.env[OTHER.variable];
  const said: string[] = [];
  const wrote = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((text: string) => {
    said.push(text);
    return true;
  }) as typeof process.stdout.write;
  try {
    tellWhatIsMissing([OTHER]);
    expect(said.join("")).toContain("packages/framework-sql/test/two.node.test.ts");

    said.length = 0;
    process.env[OTHER.variable] = "postgres://one@127.0.0.1:5432/two";
    tellWhatIsMissing([OTHER]);
    expect(said).toEqual([]);
  } finally {
    process.stdout.write = wrote;
  }
});

describe("the floor of the coverage", () => {
  test("with every address there, it is the floor of the design", () => {
    process.env[POSTGRES.variable] = "postgres://somewhere/one";
    process.env[OTHER.variable] = "postgres://somewhere/two";
    expect(coverageFloor([POSTGRES, OTHER])).toEqual({
      percent: 100,
      why: "every address is there",
    });
  });

  test("with one missing it does not apply, and says which one", () => {
    // Whole files of tests do not run, and the code they are the only cover for counts as
    // uncovered: `framework-sql` alone takes the number from 99% to 88%. Holding the same
    // floor there turns `npm run check` red for a reason that is not a fault, and the
    // first thing anybody would do about that is stop trusting the number.
    process.env[POSTGRES.variable] = "postgres://somewhere/one";
    delete process.env[OTHER.variable];
    const floor = coverageFloor([POSTGRES, OTHER]);
    expect(floor.percent).toBe(0);
    expect(floor.why).toContain(OTHER.variable);
    expect(floor.why).not.toContain(POSTGRES.variable);
  });

  test("with none of them, it names them all", () => {
    delete process.env[POSTGRES.variable];
    delete process.env[OTHER.variable];
    const floor = coverageFloor([POSTGRES, OTHER]);
    expect(floor.percent).toBe(0);
    expect(floor.why).toContain(POSTGRES.variable);
    expect(floor.why).toContain(OTHER.variable);
  });
});
