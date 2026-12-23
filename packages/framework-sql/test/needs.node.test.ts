/**
 * What happens when a database is not there, which is half of what the suite promises:
 * `npm run check` passes on a machine without one and says what did not run, and CI
 * fails instead, because there the job gives the address.
 */
import { afterEach, expect, test } from "vitest";
import {
  addressOf,
  missing,
  noticeOf,
  saidToTheWorker,
  tellWhatIsMissing,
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

test("outside CI, what is missing is said by the name of each file", () => {
  const notice = noticeOf([POSTGRES, OTHER], false);
  expect(notice).toEqual({
    say:
      "no TEST_SOMETHING_URL, TEST_OTHER_URL, so these are skipped: " +
      "packages/framework-sql/test/one.workers.test.ts, packages/framework-sql/test/two.node.test.ts",
  });
});

test("in CI, what is missing is a failure and names the variable", () => {
  const notice = noticeOf([OTHER], true);
  expect(notice).toBeDefined();
  expect(notice).toHaveProperty("fail");
  expect((notice as { fail: string }).fail).toContain("TEST_OTHER_URL");
});

test("nothing missing is nothing to say, in CI and out of it", () => {
  expect(noticeOf([], true)).toBeUndefined();
  expect(noticeOf([], false)).toBeUndefined();
});

test("the Workers runtime is told one flag for each row", () => {
  process.env[POSTGRES.variable] = "postgres://one@127.0.0.1:5432/two";
  delete process.env[OTHER.variable];
  expect(saidToTheWorker([POSTGRES, OTHER])).toEqual({ HAS_SOMETHING: true, HAS_OTHER: false });
});

test("what is missing is said out loud, and in CI it is thrown", () => {
  delete process.env[OTHER.variable];
  const said: string[] = [];
  const wrote = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((text: string) => {
    said.push(text);
    return true;
  }) as typeof process.stdout.write;
  const inCI = process.env["CI"];
  try {
    delete process.env["CI"];
    tellWhatIsMissing([OTHER]);
    expect(said.join("")).toContain("packages/framework-sql/test/two.node.test.ts");

    process.env["CI"] = "true";
    expect(() => tellWhatIsMissing([OTHER])).toThrow(/TEST_OTHER_URL/);

    said.length = 0;
    process.env[OTHER.variable] = "postgres://one@127.0.0.1:5432/two";
    tellWhatIsMissing([OTHER]);
    expect(said).toEqual([]);
  } finally {
    process.stdout.write = wrote;
    if (inCI === undefined) delete process.env["CI"];
    else process.env["CI"] = inCI;
  }
});
