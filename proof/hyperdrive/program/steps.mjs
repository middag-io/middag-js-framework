/**
 * The four steps of the proof — `up`, `test`, `down`, `check` — written over a place
 * that does the work, so that each of them can be run against a double here and against
 * Cloudflare and a real database there.
 *
 * A place answers these, and the step decides what they mean:
 *
 * - `where`: `local` or `cloud`. It is what the two checks of the proof read to know
 *   whether they can answer at all.
 * - `whatIsThere()`: every name the account and the database hold, in full. Filtering by
 *   the prefix is this program's and never the provider's.
 * - `make(prefix)`: makes everything of a run, and answers the names it made.
 * - `start({ key })` and `stop()`: puts the Worker where it can be reached, and takes it
 *   away again.
 * - `ask(path)`: one request to the Worker, with the key, answering `{ status, body }`.
 * - `measurements()`: what was timed, already in milliseconds.
 * - `numbers()`: what the two checks of the proof read — how many reads after a write
 *   came back old, and how many connections the database counted for how many requests.
 * - `remove(names)` and `otherConfigurations()`.
 */
import { acceptingSaid, untilAccepted } from "./accepting.mjs";
import { CLOUD, LOCAL, cacheJudge, poolJudge, verdictSaid } from "./judges.mjs";
import { alreadyThere, checkPrefix, toRemove, toReport } from "./names.mjs";
import { measuredSaid } from "./times.mjs";

/** How many requests in a row have to be accepted before `up` is done. */
export const IN_A_ROW = 100;

/**
 * `up`: makes everything of this run, and ends only when the Worker accepts a hundred
 * requests in a row.
 *
 * It stops before making anything when something with the prefix is already there. That
 * is either another run going on right now or the leftovers of one that failed, and both
 * of them end with this run reading somebody else's rows or `down` removing what it
 * never made.
 */
export async function up({ place, prefix, key, console, inARow = IN_A_ROW, pause }) {
  const wrong = checkPrefix(prefix);
  if (wrong.length > 0) return { ok: false, why: wrong };

  const there = await place.whatIsThere();
  const already = alreadyThere(there, prefix);
  if (already.length > 0) {
    return {
      ok: false,
      why: [
        `${already.length} name(s) with the prefix ${prefix} are already there: ${already.join(", ")}`,
        "up makes nothing when that happens: it would be writing into another run, or",
        "removing at the end what it never made. Use another prefix, or run down first.",
      ],
    };
  }

  const made = await place.make(prefix);
  for (const name of made) console.out(`made ${name}`);

  await place.start({ key });
  const accepted = await untilAccepted({
    ask: async () => (await place.ask("/ready")).status === 204,
    needed: inARow,
    ...(pause === undefined ? {} : { pause }),
  });
  console.out(acceptingSaid(accepted));

  return accepted.held ? { ok: true, made } : { ok: false, made, why: [acceptingSaid(accepted)] };
}

/**
 * `test`: the suites of the packages, the two checks of the proof, and the times.
 *
 * The suites answer from inside the Worker, where the packages are the installed ones.
 * The two checks are read here, from numbers the database and the provider give, because
 * a Worker cannot count its own connections.
 */
export async function test({ place, console }) {
  const answered = await place.ask("/suites");
  if (answered.status !== 200) {
    return { verdict: "failed", why: [`the Worker answered ${answered.status} to /suites`] };
  }

  const numbers = await place.numbers();
  const seen = [
    ...answered.body.seen,
    cacheJudge({ where: place.where, ...numbers }),
    poolJudge({ where: place.where, ...numbers }),
  ];

  const said = verdictSaid(seen, place.where);
  for (const line of said.lines) console.out(line);
  for (const one of await place.measurements()) console.out(measuredSaid(one));
  console.out(`verdict: ${said.verdict}`);

  return { verdict: said.verdict, seen };
}

/**
 * `down`: removes the exact names this run made, and lists what else is there without
 * touching it.
 */
export async function down({ place, prefix, made, console }) {
  await place.stop();
  const there = await place.whatIsThere();
  const removing = toRemove(made, there);
  await place.remove(removing);
  for (const name of removing) console.out(`removed ${name}`);

  const left = toReport(alreadyThere(await place.whatIsThere(), prefix), []);
  for (const name of left) console.out(`left alone, and not made by this run: ${name}`);

  const others = await place.otherConfigurations();
  for (const name of others)
    console.out(`points at the same database, and was not touched: ${name}`);

  return { removed: removing, left, others };
}

/**
 * `check`: what is left in each place. It has to be empty, and the output of it is what
 * goes into the issue.
 */
export async function check({ place, prefix, console }) {
  const left = alreadyThere(await place.whatIsThere(), prefix);
  for (const name of left) console.out(`left with the prefix ${prefix}: ${name}`);

  const others = await place.otherConfigurations();
  for (const name of others) console.out(`points at the same database: ${name}`);

  console.out(
    left.length === 0 ? `nothing is left with the prefix ${prefix}` : "something is left",
  );
  return { ok: left.length === 0, left, others };
}

export { CLOUD, LOCAL };
