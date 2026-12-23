/**
 * The two checks the proof makes of itself, fed the numbers that were really measured in
 * the trial of 2026-12-22 and the numbers the local runtime gives.
 *
 * A check that only knows how to say yes is not a check, so every case here is written
 * twice: once with numbers that have to hold, and once with numbers that have to fail.
 */
import { expect, test } from "vitest";
import {
  CACHE,
  CLOUD,
  LOCAL,
  POOL,
  cacheJudge,
  isNotHere,
  poolJudge,
  verdictOf,
  verdictSaid,
  // @ts-expect-error -- the program is JavaScript and has no types of its own.
} from "../program/judges.mjs";

type Checked = { name: string; held: boolean; says: string };

test("the cache is seen when a read after a write comes back old", () => {
  // The trial: 39 of 40 with the cache on.
  const held = cacheJudge({ where: CLOUD, old: 39, reads: 40 }) as Checked;

  expect(held.held).toBe(true);
  expect(held.name).toBe(CACHE);
  expect(held.says).toBe("39 of 40 reads after a write came back old");
});

test("the cache on and nothing old is a run that never went through it", () => {
  // The trial again: with the cache off, none of the forty came back old. The same
  // numbers from a run that asked for the cache mean the Worker is not where it thinks.
  const failed = cacheJudge({ where: CLOUD, old: 0, reads: 40 }) as Checked;

  expect(failed.held).toBe(false);
  expect(failed.says).toBe("0 of 40 reads after a write came back old");
});

test("a cache check that read nothing fails, and does not pass for having seen nothing", () => {
  const nothing = cacheJudge({ where: CLOUD, old: 0, reads: 0 }) as Checked;

  expect(nothing.held).toBe(false);
  expect(nothing.says).toContain("no read was made");
});

test("the pool is seen when the database counts fewer connections than there were requests", () => {
  const held = poolJudge({ where: CLOUD, connections: 6, requests: 100 }) as Checked;

  expect(held.held).toBe(true);
  expect(held.name).toBe(POOL);
  expect(held.says).toBe("6 connections of the database for 100 requests");
});

test("as many connections as requests is a Worker talking straight to the database", () => {
  const failed = poolJudge({ where: CLOUD, connections: 40, requests: 40 }) as Checked;

  expect(failed.held).toBe(false);
  expect(failed.says).toBe("40 connections of the database for 40 requests");
});

test("more connections than requests fails too", () => {
  expect((poolJudge({ where: CLOUD, connections: 41, requests: 40 }) as Checked).held).toBe(false);
});

test("a pool check that made no request fails", () => {
  const nothing = poolJudge({ where: CLOUD, connections: 0, requests: 0 }) as Checked;

  expect(nothing.held).toBe(false);
  expect(nothing.says).toContain("no request was made");
});

test("neither check answers in the local runtime, and neither says it held", () => {
  const cache = cacheJudge({ where: LOCAL, old: 0, reads: 40 }) as Checked;
  const pool = poolJudge({ where: LOCAL, connections: 40, requests: 40 }) as Checked;

  for (const answer of [cache, pool]) {
    expect(answer.held).toBe(false);
    expect(isNotHere(answer)).toBe(true);
  }
  expect(cache.says).toContain("keeps no answer of a query");
  expect(pool.says).toContain("a connection of its own");
});

test("a local run where everything else held is not a proof", () => {
  const seen = [
    { name: "a read answers", held: true, says: "it did" },
    cacheJudge({ where: LOCAL, old: 0, reads: 40 }),
    poolJudge({ where: LOCAL, connections: 40, requests: 40 }),
  ] as Checked[];

  expect(verdictOf(seen, LOCAL)).toBe("not proved here");
  // The same answers, claimed as a run in the cloud, are a failure and not a proof.
  expect(verdictOf(seen, CLOUD)).toBe("failed");
});

test("a local run that broke something is a failure, and not `not proved here`", () => {
  const seen = [
    { name: "a read answers", held: false, says: "it did not" },
    cacheJudge({ where: LOCAL, old: 0, reads: 40 }),
  ] as Checked[];

  expect(verdictOf(seen, LOCAL)).toBe("failed");
});

test("a run in the cloud where the two checks held is the proof", () => {
  const seen = [
    { name: "a read answers", held: true, says: "it did" },
    cacheJudge({ where: CLOUD, old: 39, reads: 40 }),
    poolJudge({ where: CLOUD, connections: 6, requests: 100 }),
  ] as Checked[];

  expect(verdictOf(seen, CLOUD)).toBe("proved");
});

test("a run that looked at nothing is never a proof", () => {
  // Otherwise a Worker that answered no route at all would be the greenest run there is.
  expect(verdictOf([], CLOUD)).toBe("failed");
});

test("the verdict is said with every case under it, and the local one says why", () => {
  const said = verdictSaid(
    [
      cacheJudge({ where: LOCAL, old: 0, reads: 1 }),
      { name: "a read answers", held: true, says: "it did" },
    ],
    LOCAL,
  ) as { verdict: string; lines: string[] };

  expect(said.verdict).toBe("not proved here");
  expect(said.lines[0]).toContain(CACHE);
  expect(said.lines.at(-1)).toContain("this run was local");
});
