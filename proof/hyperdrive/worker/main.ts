/**
 * The Worker of the proof: closed routes, behind a key, that run the suites of the
 * packages **as they were published**.
 *
 * Every import here resolves in the folder the packed files were installed into, and
 * nowhere else. `proof/` is not a workspace of this repository on purpose: there is no
 * `node_modules/@middag-io/framework-sql` linked to `packages/framework-sql` for these
 * names to resolve against, so a green answer from this Worker is an answer about the
 * tarball. See `proof/hyperdrive/README.md`.
 *
 * What it does **not** do yet: open a database. Nothing that opens one is exported by
 * `@middag-io/framework-sql` — `openPostgres` is reached by every test in this repository
 * through `src/`, which a package installed from npm does not have on its public surface.
 * middag-io/middag-js-framework#18 is what exports it, and the suites of
 * middag-io/middag-js-framework#15, #17 and #20 come in here when it has.
 */
import { sql } from "@middag-io/framework-sql";
import { allHeld, checked, notHere } from "@middag-io/framework-sql/testing";
import type { Checked, Seen } from "@middag-io/framework-sql/testing";

interface Bindings {
  /** The key that closes every route. It is made by `up` and is never written down. */
  readonly PROOF_KEY: string;
  /** The prefix of this run, which is in the name of everything it made. */
  readonly PROOF_PREFIX: string;
}

/** What this Worker can answer today, and it answers it about the installed packages. */
async function suitesHere(): Promise<Seen> {
  const seen: Checked[] = [];

  seen.push(
    checked(
      "the package installed from the tarball is the one this Worker imports",
      typeof sql === "function",
      `\`sql\` of @middag-io/framework-sql is ${typeof sql}`,
    ),
  );

  // The entry the suites of middag-io/middag-js-framework#15, #17 and #20 arrive by. A
  // Worker that cannot resolve it is a proof that cannot run them, and it is better to
  // learn that here than in the run that was meant to answer the release.
  const said = notHere("a name", "a reason").says;
  seen.push(
    checked(
      "the testing entry of the package resolves inside a Worker",
      said === "not answered here: a reason",
      `notHere() said ${JSON.stringify(said)}`,
    ),
  );

  return seen;
}

export default {
  async fetch(request: Request, env: Bindings): Promise<Response> {
    const given = request.headers.get("authorization");
    if (given !== `Bearer ${env.PROOF_KEY}`) {
      // Nothing of the key, and nothing of what was sent, goes into the answer.
      return Response.json({ error: "closed" }, { status: 401 });
    }

    const { pathname } = new URL(request.url);

    // What the hundred in a row of `up` ask for: the cheapest answer there is, so that
    // what it measures is whether the key has reached this place yet.
    if (pathname === "/ready") return new Response(null, { status: 204 });

    if (pathname === "/what") {
      return Response.json({ prefix: env.PROOF_PREFIX });
    }

    if (pathname === "/suites") {
      const seen = await suitesHere();
      return Response.json({ seen, held: allHeld(seen) });
    }

    return Response.json({ error: "no such route" }, { status: 404 });
  },
};
