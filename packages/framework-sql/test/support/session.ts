/**
 * What may not be asked of a connection that is shared.
 *
 * Through Hyperdrive a connection is lent for a while and given back. Anything that
 * lives in the session outlives the request that asked for it and is found by the next
 * one: a `LISTEN`, a lock of the session, a setting with no `local`, a prepared
 * statement with a name. None of them fails at once, and that is what makes them worth
 * a guard: they fail later, in another request, for another customer.
 */
import type { Sent } from "./wire.js";

export interface Finding {
  readonly statement: string;
  readonly reason: string;
}

/** The statement with its comments gone and its spaces made one. */
function plain(statement: string): string {
  return statement
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * `SET` is of the session unless it says `LOCAL`. `SET TRANSACTION` and
 * `SET CONSTRAINTS` are of the transaction by themselves and are let through.
 */
function settingOfTheSession(said: string): boolean {
  if (!/^set\b/i.test(said)) return false;
  return !/^set\s+(local|transaction|constraints)\b/i.test(said);
}

const rules: readonly { reason: string; holds: (said: string) => boolean }[] = [
  {
    reason: "a session listens for a message, and the next request hears it",
    holds: (said) => /^(listen|unlisten|notify)\b/i.test(said),
  },
  {
    reason: "a lock of the session is not given back with the connection",
    holds: (said) => /\bpg_advisory_(?!xact_)(lock|unlock)\w*\s*\(/i.test(said),
  },
  {
    reason: "a setting with no `local` stays on the connection after the request",
    holds: settingOfTheSession,
  },
  {
    reason: "`reset` changes the connection for whoever has it next",
    holds: (said) => /^reset\b/i.test(said),
  },
  {
    reason: "`set_config` with `false` is a setting of the session",
    holds: (said) => /\bset_config\s*\([^()]*,\s*(false|'f'|0)\s*\)/i.test(said),
  },
  {
    reason: "a prepared statement with a name lives in the session",
    holds: (said) => /^(prepare|deallocate)\b/i.test(said),
  },
];

/** Why this statement may not be sent on a connection that is shared, if it may not. */
export function findingOf(sent: Sent): Finding | undefined {
  const said = plain(sent.statement);
  if (sent.kind === "P" && sent.named !== "") {
    return {
      statement: said,
      reason: "a prepared statement with a name lives in the session",
    };
  }
  for (const rule of rules) {
    if (rule.holds(said)) return { statement: said, reason: rule.reason };
  }
  return undefined;
}

/** Everything of a session in what the client sent, in the order it sent it. */
export function findingsIn(sent: readonly Sent[]): readonly Finding[] {
  const found: Finding[] = [];
  for (const one of sent) {
    const finding = findingOf(one);
    if (finding !== undefined) found.push(finding);
  }
  return found;
}
