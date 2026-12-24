/**
 * `up` ends only when a hundred requests in a row are accepted.
 *
 * In the trial of 2026-12-22, eight of the first two hundred requests were refused,
 * seconds after the key was set — the Worker was deployed, the route answered, and the
 * key had not reached every place yet. A proof that starts measuring there reads those
 * refusals as a result of the thing it is measuring.
 *
 * A hundred **in a row**, and not a hundred accepted: a refusal in the middle means the
 * setting is still spreading, so the count starts again from zero.
 */

/**
 * Asks until a hundred in a row are accepted, or until it has asked too many times.
 *
 * `ask()` answers whether this request was accepted; anything it throws is a refusal
 * like any other, because a connection that is refused outright is the same news as a
 * `403`. `pause(after)` is given the number of requests asked so far, so a caller can
 * wait between them; the default waits for nothing, which is what a test wants.
 */
export async function untilAccepted({ ask, needed = 100, most = 1000, pause }) {
  let inARow = 0;
  let tried = 0;
  let refused = 0;
  let longest = 0;

  while (inARow < needed && tried < most) {
    tried += 1;
    let accepted;
    try {
      accepted = await ask(tried);
    } catch {
      accepted = false;
    }
    if (accepted) {
      inARow += 1;
      longest = Math.max(longest, inARow);
    } else {
      refused += 1;
      inARow = 0;
    }
    if (pause !== undefined) await pause(tried);
  }

  return { held: inARow >= needed, tried, refused, longest, needed };
}

/** What the run says about it, in one line, whichever way it went. */
export function acceptingSaid(seen) {
  const how = `${seen.tried} asked, ${seen.refused} refused, ${seen.longest} in a row at the most`;
  return seen.held
    ? `${seen.needed} in a row were accepted: ${how}`
    : `${seen.needed} in a row were never accepted: ${how}`;
}
