/**
 * The file that is the program. It is three lines, and all three are the wiring between
 * `main` and the process: the arguments, the two places it writes, and the code it leaves
 * with. Nothing else proves that wiring, so this runs the file itself.
 */
import { afterEach, expect, test } from "vitest";

const argv = process.argv;
const code = process.exitCode;

afterEach(() => {
  process.argv = argv;
  process.exitCode = code;
});

test("the program reads its arguments from the process and answers with a code", async () => {
  // A command it does not have, which is the one answer that writes to both places: the
  // refusal to the error stream and what it does have to the other.
  process.argv = ["node", "framework-sql", "migrat"];
  const written: string[] = [];
  const failed: string[] = [];
  const wrote = process.stdout.write.bind(process.stdout);
  const complained = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((line: string) => {
    written.push(String(line));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((line: string) => {
    failed.push(String(line));
    return true;
  }) as typeof process.stderr.write;

  try {
    // Imported for its effect, which is the whole of the file: with no command it says
    // what it does and leaves with 2.
    await import("../src/program/bin.js");
  } finally {
    process.stdout.write = wrote;
    process.stderr.write = complained;
  }

  expect(failed.join("")).toContain("migrat");
  expect(written.join("")).toContain("framework-sql <command>");
  expect(process.exitCode).toBe(2);
});
