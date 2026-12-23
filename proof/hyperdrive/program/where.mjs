/**
 * The ports the local run uses, worked out from the folder it runs in.
 *
 * Two checkouts of this repository on one machine run the suite at the same time, and a
 * port written down as a number is the one thing they then fight over: a run that fails
 * with `EADDRINUSE` because of a run in another folder is a red build nobody can read.
 * `packages/framework-sql/test/support/where.ts` works the same way and for the same
 * reason; this is the proof's own pair of ports, so that the two cannot meet either.
 */

/** A number from the path, so that two folders answer differently and one answers the same. */
function baseFrom(where) {
  let hash = 0;
  for (const letter of where) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
  return 41_000 + (hash % 1000) * 4;
}

/** The two ports of a local run: the Worker, and the inspector `wrangler dev` opens. */
export function portsFrom(environment = process.env, where = process.cwd()) {
  const given = environment["PROOF_PORT"];
  const base = given === undefined || given === "" ? baseFrom(where) : Number(given);
  if (!Number.isInteger(base) || base < 1024 || base > 65_000) {
    throw new Error(`PROOF_PORT ${JSON.stringify(given)} is not a port this run can use`);
  }
  return { worker: base, inspector: base + 1 };
}
