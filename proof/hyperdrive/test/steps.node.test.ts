/**
 * The four steps, driven against a place that answers like a provider and a database
 * without being either. What is proved here is the discipline: the prefix, the hundred
 * in a row, what `down` may remove and what it may not, and that a run that cannot
 * answer the two checks of itself never calls itself a proof.
 */
import { expect, test } from "vitest";
// @ts-expect-error -- the program is JavaScript and has no types of its own.
import { CLOUD, LOCAL, check, down, test as testStep, up } from "../program/steps.mjs";

type Lines = { out(line: string): void; lines: string[] };
type Answer = { status: number; body?: unknown };

function writing(): Lines {
  const lines: string[] = [];
  return { out: (line: string) => lines.push(line), lines };
}

/** A place that does nothing but remember what it was asked. */
function place(
  options: {
    where?: string;
    there?: string[];
    makes?: string[];
    answers?: (path: string, asked: number) => Answer;
    numbers?: Record<string, number>;
    others?: string[];
  } = {},
) {
  const state = {
    where: options.where ?? CLOUD,
    there: [...(options.there ?? [])],
    started: 0,
    stopped: 0,
    asked: 0,
    removed: [] as string[],
    made: [] as string[],
    whatIsThere: () => Promise.resolve([...state.there]),
    make: (prefix: string) => {
      state.made = options.makes ?? [`${prefix}_notes`];
      state.there.push(...state.made);
      return Promise.resolve(state.made);
    },
    start: () => {
      state.started += 1;
      return Promise.resolve();
    },
    stop: () => {
      state.stopped += 1;
      return Promise.resolve();
    },
    ask: (path: string) => {
      state.asked += 1;
      const answer = options.answers?.(path, state.asked) ?? { status: 204 };
      return Promise.resolve(answer);
    },
    numbers: () =>
      Promise.resolve(options.numbers ?? { old: 39, reads: 40, connections: 6, requests: 100 }),
    measurements: () => Promise.resolve([{ name: "a read", count: 3, median: 22, p95: 25 }]),
    remove: (names: string[]) => {
      state.removed.push(...names);
      state.there = state.there.filter((name) => !names.includes(name));
      return Promise.resolve();
    },
    otherConfigurations: () => Promise.resolve(options.others ?? []),
  };
  return state;
}

test("`up` makes what it has to and waits for a hundred in a row", async () => {
  const console = writing();
  const where = place();

  const done = (await up({
    place: where,
    prefix: "proof27a",
    key: "a-key",
    console,
    inARow: 100,
  })) as {
    ok: boolean;
    made: string[];
  };

  expect(done.ok).toBe(true);
  expect(done.made).toEqual(["proof27a_notes"]);
  expect(where.started).toBe(1);
  expect(where.asked).toBe(100);
  expect(console.lines).toContain("made proof27a_notes");
});

test("`up` stops before making anything when the prefix is already there", async () => {
  const console = writing();
  const where = place({ there: ["customers", "proof27a_notes"] });

  const done = (await up({ place: where, prefix: "proof27a", key: "a-key", console })) as {
    ok: boolean;
    why: string[];
  };

  expect(done.ok).toBe(false);
  expect(done.why[0]).toContain("proof27a_notes");
  // Nothing was made and nothing was started: this is the whole point of stopping.
  expect(where.made).toEqual([]);
  expect(where.started).toBe(0);
});

test("a prefix of another run that starts with the same letters is not ours", async () => {
  const console = writing();
  const where = place({ there: ["proof27abc_notes"] });

  expect(
    ((await up({ place: where, prefix: "proof27a", key: "k", console })) as { ok: boolean }).ok,
  ).toBe(true);
});

test("`up` refuses a prefix that is not a prefix, before it asks the provider anything", async () => {
  const console = writing();
  const where = place();

  const done = (await up({ place: where, prefix: "AB", key: "k", console })) as {
    ok: boolean;
    why: string[];
  };

  expect(done.ok).toBe(false);
  expect(done.why[0]).toContain("four to sixteen");
  expect(where.there).toEqual([]);
});

test("`up` does not end while requests are still being refused", async () => {
  const console = writing();
  // The trial: eight of the first two hundred, and then it settles.
  const refusals = new Set([3, 11, 12, 40, 77, 101, 150, 199]);
  const where = place({
    answers: (_path, asked) => ({ status: refusals.has(asked) ? 503 : 204 }),
  });

  const done = (await up({ place: where, prefix: "proof27a", key: "k", console })) as {
    ok: boolean;
  };

  expect(done.ok).toBe(true);
  expect(where.asked).toBe(299);
  expect(console.lines.at(-1)).toContain("100 in a row were accepted: 299 asked, 8 refused");
});

test("a Worker that never settles leaves `up` saying so, and not half done", async () => {
  const console = writing();
  const where = place({ answers: () => ({ status: 503 }) });

  const done = (await up({ place: where, prefix: "proof27a", key: "k", console, inARow: 5 })) as {
    ok: boolean;
    why: string[];
  };

  expect(done.ok).toBe(false);
  expect(done.why[0]).toContain("never accepted");
});

test("`test` is a proof in the cloud when the suites and the two checks held", async () => {
  const console = writing();
  const where = place({
    answers: () => ({
      status: 200,
      body: { seen: [{ name: "a write holds", held: true, says: "it did" }] },
    }),
    numbers: { old: 39, reads: 40, connections: 6, requests: 100 },
  });

  const done = (await testStep({ place: where, console })) as { verdict: string };

  expect(done.verdict).toBe("proved");
  expect(console.lines.at(-1)).toBe("verdict: proved");
  expect(console.lines.some((line) => line.includes("median 22 ms"))).toBe(true);
});

test("the same green suites with the cache unseen are not a proof", async () => {
  // This is what the two checks are for: the suites pass either way.
  const console = writing();
  const where = place({
    answers: () => ({
      status: 200,
      body: { seen: [{ name: "a write holds", held: true, says: "it did" }] },
    }),
    numbers: { old: 0, reads: 40, connections: 100, requests: 100 },
  });

  const done = (await testStep({ place: where, console })) as { verdict: string };

  expect(done.verdict).toBe("failed");
});

test("a local run is `not proved here`, however green it was", async () => {
  const console = writing();
  const where = place({
    where: LOCAL,
    answers: () => ({
      status: 200,
      body: { seen: [{ name: "a write holds", held: true, says: "it did" }] },
    }),
    numbers: { old: 0, reads: 40, connections: 40, requests: 40 },
  });

  const done = (await testStep({ place: where, console })) as { verdict: string };

  expect(done.verdict).toBe("not proved here");
  expect(console.lines.some((line) => line.includes("not answered here"))).toBe(true);
});

test("a Worker that does not answer the suites is a failure and not an empty run", async () => {
  const console = writing();
  const where = place({ answers: () => ({ status: 500 }) });

  const done = (await testStep({ place: where, console })) as { verdict: string; why: string[] };

  expect(done.verdict).toBe("failed");
  expect(done.why[0]).toContain("500");
});

test("`down` removes the names of this run, and leaves everything else where it was", async () => {
  const console = writing();
  const where = place({
    there: ["customers", "proof27a_notes", "proof27a_leftover"],
    others: ["someone-elses-configuration"],
  });

  const done = (await down({
    place: where,
    prefix: "proof27a",
    made: ["proof27a_notes", "proof27a-reader"],
    console,
  })) as { removed: string[]; left: string[]; others: string[] };

  expect(done.removed).toEqual(["proof27a_notes"]);
  // Made by nobody here, and carrying the prefix: said, never removed.
  expect(done.left).toEqual(["proof27a_leftover"]);
  expect(where.there).toContain("customers");
  expect(where.stopped).toBe(1);
  expect(done.others).toEqual(["someone-elses-configuration"]);
  expect(console.lines.some((line) => line.includes("points at the same database"))).toBe(true);
});

test("`check` is the empty answer that ends a run, and says what is left when it is not", async () => {
  const console = writing();
  const empty = (await check({
    place: place({ there: ["customers"] }),
    prefix: "proof27a",
    console,
  })) as {
    ok: boolean;
  };

  expect(empty.ok).toBe(true);
  expect(console.lines.at(-1)).toBe("nothing is left with the prefix proof27a");

  const other = writing();
  const left = (await check({
    place: place({ there: ["proof27a_notes"] }),
    prefix: "proof27a",
    console: other,
  })) as { ok: boolean; left: string[] };

  expect(left.ok).toBe(false);
  expect(left.left).toEqual(["proof27a_notes"]);
});
