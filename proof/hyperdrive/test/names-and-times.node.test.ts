/** The prefix discipline, the hundred in a row, and the times. */
import { expect, test } from "vitest";
// @ts-expect-error -- the program is JavaScript and has no types of its own.
import { acceptingSaid, untilAccepted } from "../program/accepting.mjs";
import {
  alreadyThere,
  checkPrefix,
  mine,
  resource,
  table,
  toRemove,
  toReport,
  // @ts-expect-error -- the program is JavaScript and has no types of its own.
} from "../program/names.mjs";
// @ts-expect-error -- the program is JavaScript and has no types of its own.
import { measured, measuredSaid, median, percentile, timing } from "../program/times.mjs";

type Accepted = { held: boolean; tried: number; refused: number; longest: number; needed: number };

test("a prefix is a short word of letters and digits", () => {
  expect(checkPrefix("proof27a")).toEqual([]);
  for (const wrong of ["", "ab", "27proof", "proof_27", "PROOF27", "p".repeat(17), undefined]) {
    expect(checkPrefix(wrong as string), JSON.stringify(wrong)).toHaveLength(1);
  }
});

test("everything made carries the prefix, in the shape of what it is", () => {
  expect(table("proof27a", "notes")).toBe("proof27a_notes");
  expect(resource("proof27a", "reader")).toBe("proof27a-reader");
  expect(mine("proof27a_notes", "proof27a")).toBe(true);
  expect(mine("proof27a-reader", "proof27a")).toBe(true);
  // A name that only starts with the same letters is not ours: `proof27abc` is another
  // run's prefix, and removing its tables would be this program destroying somebody's work.
  expect(mine("proof27abc_notes", "proof27a")).toBe(false);
});

test("`up` sees what is already there with the prefix", () => {
  const there = ["customers", "proof27a_notes", "proof27abc_notes", "proof27a-reader"];

  expect(alreadyThere(there, "proof27a")).toEqual(["proof27a_notes", "proof27a-reader"]);
  expect(alreadyThere(["customers", "orders"], "proof27a")).toEqual([]);
});

test("`down` removes the exact names it made, and nothing else that looks like them", () => {
  const made = ["proof27a_notes", "proof27a-reader"];
  const there = ["proof27a_notes", "proof27a_leftover", "customers"];

  // The leftover carries the prefix and this run did not make it: it is listed, never removed.
  expect(toRemove(made, there)).toEqual(["proof27a_notes"]);
  expect(toReport(there, made)).toEqual(["proof27a_leftover", "customers"]);
});

test("a hundred in a row, with eight of the first two hundred refused", async () => {
  // The trial of 2026-12-22: the refusals come early, seconds after the key is set.
  const refusals = new Set([3, 11, 12, 40, 77, 101, 150, 199]);
  const seen = (await untilAccepted({
    ask: (which: number) => !refusals.has(which),
    needed: 100,
    most: 1000,
  })) as Accepted;

  expect(seen.held).toBe(true);
  // It could not have ended before the last refusal, and it needed a hundred after it.
  expect(seen.tried).toBe(299);
  expect(seen.refused).toBe(8);
  expect(acceptingSaid(seen)).toContain("100 in a row were accepted");
});

test("a run of ninety-nine is not a hundred, and the count starts again", async () => {
  const refusals = new Set([100, 200]);
  const seen = (await untilAccepted({
    ask: (which: number) => !refusals.has(which),
    needed: 100,
    most: 400,
  })) as Accepted;

  // Ninety-nine, a refusal, ninety-nine, a refusal, and only then a hundred.
  expect(seen.held).toBe(true);
  expect(seen.tried).toBe(300);
  expect(seen.longest).toBe(100);
});

test("a Worker that goes on refusing is given up on, and says what it saw", async () => {
  const seen = (await untilAccepted({ ask: () => false, needed: 100, most: 120 })) as Accepted;

  expect(seen.held).toBe(false);
  expect(seen.tried).toBe(120);
  expect(seen.longest).toBe(0);
  expect(acceptingSaid(seen)).toContain("never accepted");
});

test("a request that throws is a refusal like any other", async () => {
  let asked = 0;
  const seen = (await untilAccepted({
    ask: () => {
      asked += 1;
      if (asked <= 2) throw new Error("connection refused");
      return true;
    },
    needed: 3,
    most: 10,
  })) as Accepted;

  expect(seen.held).toBe(true);
  expect(seen.refused).toBe(2);
});

test("the caller is given every request, so that it can wait between them", async () => {
  const waited: number[] = [];
  await untilAccepted({
    ask: () => true,
    needed: 3,
    most: 10,
    pause: (which: number) => {
      waited.push(which);
      return Promise.resolve();
    },
  });

  expect(waited).toEqual([1, 2, 3]);
});

test("the median is the middle, and the 95th is a value that was measured", () => {
  const samples = [10, 12, 11, 13, 500];

  expect(median(samples)).toBe(12);
  expect(percentile(samples, 95)).toBe(500);
  // Even count: the two in the middle.
  expect(median([10, 20, 30, 40])).toBe(25);
  // The nearest rank, so what comes out is one of the samples and never between two.
  expect(percentile([1, 2, 3, 4], 50)).toBe(2);
});

test("the 95th is the value of a sample, taken by the nearest rank", () => {
  // Twelve samples is where the two ways of reading a percentile part company: the rank
  // is 11.4, so the nearest rank is the twelfth sample and a rounded one is the eleventh.
  // The nearest rank is the rule here, because what comes out has to be a time something
  // really took.
  const samples = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 900];

  expect(percentile(samples, 95)).toBe(900);
  expect(percentile(samples, 90)).toBe(11);
});

test("a measurement of nothing is refused, and is not zero milliseconds", () => {
  expect(() => median([])).toThrow(/there are none/);
  expect(() => percentile([], 95)).toThrow(/there are none/);
  expect(() => median([Number.NaN])).toThrow(/not a time/);
  expect(() => median([-1])).toThrow(/not a time/);
  expect(() => percentile([1], 0)).toThrow(/not a percentile/);
  expect(() => percentile([1], 101)).toThrow(/not a percentile/);
});

test("a measurement says what it is, how many, and both numbers", () => {
  const one = measured("read, near the database", [22, 25, 23, 24, 540]) as {
    name: string;
    count: number;
    median: number;
    p95: number;
  };

  expect(one).toEqual({ name: "read, near the database", count: 5, median: 24, p95: 540 });
  expect(measuredSaid(one)).toBe("read, near the database: median 24 ms, 95th 540 ms, over 5");
});

test("the times are measured one at a time, with the clock the caller gives", async () => {
  let at = 0;
  const samples = (await timing(
    3,
    () => Promise.resolve(),
    () => (at += 5),
  )) as number[];

  // The clock moves five each reading, and each sample is the second reading less the first.
  expect(samples).toEqual([5, 5, 5]);
});
