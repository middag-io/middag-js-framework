/**
 * One prefix, and everything this proof makes starts with it.
 *
 * The proof makes tables in a database somebody else owns and configurations in an
 * account somebody else uses. The prefix is what tells the two apart afterwards: what
 * has it was made here and may be removed, what does not was there before and is not
 * this program's to touch. `middag-io/middag-js-framework#27` asks for the discipline in
 * both directions — `up` stops when something with the prefix is already there, and
 * `down` removes only the exact names this run made.
 *
 * Why `up` stops rather than carrying on: a name with the prefix that this run did not
 * make is either another run of the proof going on right now, or the leftovers of one
 * that failed. Writing into the first is two proofs reading each other's rows, and
 * removing the second at the end is a `down` that takes away what it never made.
 */

/**
 * A prefix is lower case letters and digits, starting with a letter, four to sixteen
 * long. It goes into the name of a table and into the name of a configuration of a
 * provider, so it is what both of them accept, and short enough to leave room.
 */
export const SHAPE = /^[a-z][a-z0-9]{3,15}$/;

/** What is wrong with a prefix, or nothing. */
export function checkPrefix(prefix) {
  if (typeof prefix !== "string" || !SHAPE.test(prefix)) {
    return [
      `the prefix ${JSON.stringify(prefix)} is not four to sixteen of a-z and 0-9, starting with a letter`,
    ];
  }
  return [];
}

/** The name of a table of this run. Underscore, because it is read as SQL. */
export function table(prefix, what) {
  return `${prefix}_${what}`;
}

/** The name of a resource of a provider of this run. */
export function resource(prefix, what) {
  return `${prefix}-${what}`;
}

/** Whether a name was made by a run with this prefix. */
export function mine(name, prefix) {
  return name === prefix || name.startsWith(`${prefix}_`) || name.startsWith(`${prefix}-`);
}

/**
 * What is already there with this prefix. An empty list is what lets `up` go on.
 *
 * `names` is everything the provider or the database answered, in full: deciding what
 * is there is this program's, and never the provider's filter, which answers what it
 * feels like answering and has no idea what a prefix means here.
 */
export function alreadyThere(names, prefix) {
  return names.filter((name) => mine(name, prefix));
}

/**
 * What `down` removes: the exact names this run wrote down, and only the ones that are
 * still there. A name with the prefix that this run did not make is not removed, however
 * much it looks like one of ours.
 */
export function toRemove(made, there) {
  const standing = new Set(there);
  return made.filter((name) => standing.has(name));
}

/**
 * What `down` and `check` say without touching it: everything else that is there and
 * points at the same database. `middag-io/middag-js-framework#27` asks for the list
 * because a configuration of somebody else's that reads this database is a thing the
 * person running the proof has to know about, and is not a thing the proof may remove.
 */
export function toReport(there, made) {
  const ours = new Set(made);
  return there.filter((name) => !ours.has(name));
}
