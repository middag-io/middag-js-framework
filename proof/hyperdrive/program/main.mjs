#!/usr/bin/env node
/**
 * The program of the proof: `up`, `test`, `down`, `check`, and `whole`, which is the
 * four of them in order and is what the local run is.
 *
 * It reads everything it is given from the environment, writes none of it anywhere, and
 * leaves with a code: 0 when the step held, 1 when it did not, 2 when it was not given
 * what it needs. `middag-io/middag-js-framework#27` is the issue it answers.
 */
import { parseArgs } from "node:util";
import { CLOUD, LOCAL } from "./judges.mjs";
import { localPlace } from "./place-local.mjs";
import { bytesOf, missingSaid, settingsFrom, tooShortSaid, writing } from "./secrets.mjs";
import { check, down, test, up } from "./steps.mjs";
import { portsFrom } from "./where.mjs";

const USAGE = `proof-hyperdrive <step> [--where local|cloud]

  up      Makes everything of this run, with one prefix, and ends when the Worker
          has accepted a hundred requests in a row.
  test    The suites, from inside the Worker, with the two checks the proof makes
          of itself and the times.
  down    Removes the exact names this run made, and lists what it did not.
  check   What is left anywhere. It has to be nothing.
  whole   up, test, down and check, in order, in one run. The local run is this one.

Everything it is given comes from the environment, and nothing has a value by default.`;

/**
 * What two runs of `test` did not answer the same way.
 *
 * By name and by whether it held, and not by what it said: a case that says how many
 * milliseconds something took says something else every time, and that is not a case
 * answering differently.
 */
export function different(first, second) {
  const where = new Map(second.map((one) => [one.name, one]));
  const changed = [];
  for (const one of first) {
    const other = where.get(one.name);
    if (other === undefined) {
      changed.push(`${one.name} — the second run did not look at it`);
      continue;
    }
    if (other.held !== one.held) {
      changed.push(
        `${one.name} — ${one.held ? "held" : "did not hold"}, then ${other.held ? "held" : "did not"}`,
      );
    }
  }
  for (const one of second) {
    if (!first.some((before) => before.name === one.name)) {
      changed.push(`${one.name} — only the second run looked at it`);
    }
  }
  return changed;
}

/** The place a step runs in. `cloud` is not written yet: it waits for the account. */
export function placeFor({ where, root, settings, ports, console }) {
  if (where === LOCAL) {
    return localPlace({
      root,
      administrator: settings["PROOF_DATABASE_ADMIN_URL"],
      ports,
      console,
    });
  }
  throw new Error(
    "the place `cloud` is not written yet: it is the run that needs the account, and the\n" +
      "resources of it are approved by a maintainer. See middag-io/middag-js-framework#27.",
  );
}

/**
 * `makePlace` is given so that a test can drive the whole program against a place of its
 * own. It is the one seam here: everything else a test needs, it can pass in.
 */
export async function main(argv, console, environment, root, makePlace = placeFor) {
  let step;
  let values;
  try {
    const read = parseArgs({
      args: argv,
      options: { where: { type: "string", default: LOCAL } },
      allowPositionals: true,
    });
    step = read.positionals[0];
    values = read.values;
  } catch (problem) {
    console.err(problem.message);
    console.err(USAGE);
    return 2;
  }

  if (step === undefined || !["up", "test", "down", "check", "whole"].includes(step)) {
    console.err(USAGE);
    return 2;
  }
  const where = values.where === CLOUD ? CLOUD : LOCAL;

  const { values: settings, missing, tooShort } = settingsFrom(environment, where);
  if (missing.length > 0 || tooShort.length > 0) {
    if (missing.length > 0) for (const line of missingSaid(missing)) console.err(line);
    if (tooShort.length > 0) for (const line of tooShortSaid(tooShort)) console.err(line);
    return 2;
  }

  // From here on every line goes through the guard: a line that carries a credential is
  // written with the mark in its place, and the run fails whatever else it did.
  const guarded = writing(console, bytesOf(settings));
  const prefix = settings["PROOF_PREFIX"];
  const key = settings["PROOF_KEY"];
  const ports = portsFrom(environment, root);
  const place = makePlace({ where, root, settings, ports, console: guarded });

  let left = 0;
  let made = [];
  try {
    if (step === "up" || step === "whole") {
      const done = await up({ place, prefix, key, console: guarded });
      made = done.made ?? [];
      if (!done.ok) {
        for (const line of done.why) guarded.err(line);
        left = 1;
      }
    }
    if (left === 0 && (step === "test" || step === "whole")) {
      const done = await test({ place, console: guarded });
      if (done.verdict === "failed") {
        for (const line of done.why ?? []) guarded.err(line);
        left = 1;
      }
      // `middag-io/middag-js-framework#27`: each question starts from the same data, so
      // that `test` can run twice. The second run is where that is found out — a case
      // that leaves something behind answers differently the second time, and a run that
      // only ever happened once would never say so.
      if (left === 0 && step === "whole") {
        const again = await test({
          place,
          console: { out: () => undefined, err: () => undefined },
        });
        const changed = different(done.seen, again.seen);
        if (changed.length > 0) {
          guarded.err("the second run of test did not see what the first one saw:");
          for (const line of changed) guarded.err(`  ${line}`);
          left = 1;
        } else {
          guarded.out(`test run twice: the same ${done.seen.length} answers both times`);
        }
      }
    }
    if (step === "down" || step === "whole") {
      await down({ place, prefix, made, console: guarded });
    }
    if (step === "check" || step === "whole") {
      const done = await check({ place, prefix, console: guarded });
      if (!done.ok) left = 1;
    }
  } catch (problem) {
    guarded.err(String(problem?.message ?? problem));
    left = 1;
  } finally {
    // A run that failed keeps the folder it built in: it is the only copy of what ran.
    await place.stop({ keep: left !== 0 });
  }

  if (guarded.findings.length > 0) {
    // Nothing of the value reached the output — the mark went out in its place — and the
    // run still fails, because a program that tried to print a credential is a program
    // to fix before it is run against anything real.
    for (const finding of guarded.findings) console.err(finding);
    left = 1;
  }
  return left;
}
