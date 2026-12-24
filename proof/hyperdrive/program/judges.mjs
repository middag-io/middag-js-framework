/**
 * The two checks the proof makes of itself. Without them the green answers prove nothing,
 * because a run that never reached Hyperdrive answers green for the same reason a run
 * that did: the queries worked.
 *
 * 1. **With the cache on, a read after a write has to come back old.** That is the one
 *    thing only the cache of Hyperdrive does. In the trial of 2026-12-22, 39 of 40 reads
 *    after a write came back old with the cache on, and none did with it off. A run that
 *    turned the cache on and saw no old value never went through the cache, so the run
 *    that turned it off proved nothing about it either.
 * 2. **The connections of the database have to be fewer than the requests.** That is the
 *    one thing only the pool of Hyperdrive does. As many connections as requests is a
 *    Worker talking straight to the database, whatever the binding says.
 *
 * Neither can be answered in the local runtime, and that is the point of writing them
 * down: the local runtime has no query cache at all, and each `Context` opens a
 * connection of its own, so a green answer there would be saying the opposite of what is
 * true. They answer `not answered here`, by name, and a run that has to prove something
 * refuses to call that a proof.
 *
 * The shape of an answer is the `Checked` of `@middag-io/framework-sql/testing`, written
 * out rather than imported: this is the program on the host, which runs from the
 * repository and installs nothing, while the suites run inside the Worker, which installs
 * the packed packages and imports them from there.
 */

/** Where a run of the proof happened, and it is one of two places. */
export const LOCAL = "local";
export const CLOUD = "cloud";

/** What a suite answers when the thing it looks at cannot be answered where it ran. */
export function notHere(name, why) {
  return { name, held: false, says: `not answered here: ${why}` };
}

/** Whether an answer is one of those. */
export function isNotHere(checked) {
  return checked.says.startsWith("not answered here:");
}

export const CACHE = "with the cache on, a read after a write comes back old";
export const POOL = "the connections of the database are fewer than the requests";

/**
 * The first check. `old` is how many of the reads after a write came back with the value
 * from before it, out of `reads`.
 */
export function cacheJudge({ where, old, reads }) {
  if (where === LOCAL) {
    return notHere(CACHE, "the local runtime keeps no answer of a query, by design");
  }
  const how = `${old} of ${reads} reads after a write came back old`;
  if (reads === 0)
    return { name: CACHE, held: false, says: "no read was made, so nothing was seen" };
  return { name: CACHE, held: old > 0, says: how };
}

/**
 * The second check. `connections` is how many connections the database itself counted
 * while `requests` requests were answered — read from the database, and never from what
 * the Worker believes it opened.
 */
export function poolJudge({ where, connections, requests }) {
  if (where === LOCAL) {
    return notHere(
      POOL,
      "each context opens a connection of its own here, so there are as many as requests",
    );
  }
  const how = `${connections} connections of the database for ${requests} requests`;
  if (requests === 0)
    return { name: POOL, held: false, says: "no request was made, so nothing was counted" };
  return { name: POOL, held: connections < requests, says: how };
}

/**
 * What a run amounts to.
 *
 * `proved` is for a run in the cloud where everything held, and for nothing else. A run
 * in the local runtime is `not proved here` even when every case it could answer held —
 * it is the run that says the program works, not the run that says Hyperdrive does. A
 * `failed` is anything that did not hold and was not one of the two above.
 */
export function verdictOf(seen, where) {
  const failed = seen.filter((one) => !one.held);
  if (where === LOCAL) {
    const real = failed.filter((one) => !isNotHere(one));
    return real.length === 0 ? "not proved here" : "failed";
  }
  if (seen.length === 0) return "failed";
  return failed.length === 0 ? "proved" : "failed";
}

/** The lines of the verdict, in the order a person reads them: what failed, then what it is. */
export function verdictSaid(seen, where) {
  const verdict = verdictOf(seen, where);
  const lines = seen.map((one) => `${one.held ? "held " : "no   "} ${one.name} — ${one.says}`);
  if (verdict === "not proved here") {
    lines.push("not proved here: this run was local, and the two checks of itself cannot answer.");
  }
  return { verdict, lines };
}
