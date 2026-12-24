/**
 * The place the proof runs when there is no cloud: the local runtime, with `wrangler dev`
 * serving the Worker that was built from the packed packages, and a Postgres that the
 * person running it already has.
 *
 * What this place can prove: that the program runs whole — the prefix, the database built
 * the way the `README.md` of the package says to build one, the hundred in a row, a store
 * opened through a Hyperdrive binding from inside a Worker whose packages came out of the
 * tarballs, what `down` removes and what it leaves, and that `check` ends empty.
 *
 * What it cannot prove, and says so by name: everything Hyperdrive does. There is no
 * query cache here, and each context opens a connection of its own, so the two checks the
 * proof makes of itself answer `not answered here`, and the verdict of a local run is
 * `not proved here`. See `program/judges.mjs`, which is where that is decided.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL } from "./judges.mjs";
import {
  connectionsOf,
  everythingNamed,
  makeTheDatabase,
  migrate,
  removeNamed,
  seed,
  whatIsThere,
} from "./setting-up.mjs";
import { buildWorker, checkInstalled, stage } from "./staged.mjs";
import { measured } from "./times.mjs";

/** The packages the Worker installs. Everything else it needs comes with them. */
export const PACKAGES = [
  "@middag-io/framework",
  "@middag-io/framework-hono",
  "@middag-io/framework-sql",
];

/** Waits until something answers on the port at all, whatever it answers. */
async function answering(address, { tries = 120, waitMs = 500 } = {}) {
  for (let at = 0; at < tries; at += 1) {
    try {
      await fetch(address, { signal: AbortSignal.timeout(2000) });
      return true;
    } catch {
      await new Promise((then) => setTimeout(then, waitMs));
    }
  }
  return false;
}

/**
 * The local place.
 *
 * `administrator` is the address of somebody who may make a database and the users of it.
 * It is a credential: it reaches `psql` through its environment, and no file, no command
 * line and no line of output.
 */
export function localPlace({ root, administrator, ports, console, folder = undefined }) {
  const where = mkdtempSync(join(tmpdir(), "proof-hyperdrive-"));
  const staged = folder ?? where;
  let dev;
  let built = false;
  let key;
  let prefix;
  let database;
  let requests = 0;

  const worker = `http://127.0.0.1:${ports.worker}`;

  const ask = async (path, options = {}) => {
    requests += 1;
    try {
      const answered = await fetch(`${worker}${path}`, {
        ...options,
        headers: { authorization: `Bearer ${key.reveal()}`, ...(options.headers ?? {}) },
        signal: AbortSignal.timeout(120_000),
      });
      const body = answered.status === 204 ? undefined : await answered.json();
      return { status: answered.status, body };
    } catch (problem) {
      // A request that never arrived is a refusal, and `up` counts it as one.
      return { status: 0, body: { error: String(problem?.message ?? problem) } };
    }
  };

  return {
    where: LOCAL,
    folder: staged,

    async whatIsThere() {
      return whatIsThere(administrator);
    },

    /**
     * Everything of a run: the packages installed where the Worker reads them, and then
     * the database, built with the files that were installed.
     *
     * The staging comes first because `users.sql` is one of those files: what runs
     * against the database is the one the package published, and never the one in the
     * working tree.
     */
    async make(forPrefix) {
      prefix = forPrefix;
      console.out("packing the packages and installing them where the Worker will read them");
      stage({ root, folder: staged, names: PACKAGES });
      const wrong = checkInstalled(staged, PACKAGES);
      if (wrong.length > 0) throw new Error(wrong.join("\n"));

      database = makeTheDatabase({
        administrator,
        prefix: forPrefix,
        usersSql: join(staged, "node_modules/@middag-io/framework-sql/users.sql"),
        console,
      });
      migrate({
        program: join(staged, "node_modules/.bin/framework-sql"),
        owner: database.owner,
        names: database.names,
        folder: join(root, "proof/hyperdrive/migrations"),
        console,
      });
      seed(database.owner);
      return everythingNamed(forPrefix);
    },

    async start({ key: given }) {
      key = given;
      console.out("building the Worker from the installed packages");
      buildWorker({ root, folder: staged, into: join(staged, "built") });
      built = true;

      dev = spawn(
        join(root, "node_modules/.bin/wrangler"),
        [
          "dev",
          "--config",
          join(staged, "wrangler.jsonc"),
          "--port",
          String(ports.worker),
          "--inspector-port",
          String(ports.inspector),
          // The key of the run, made for it and gone with it. A credential that was
          // *given* to the proof never reaches a command line: the addresses of the
          // database below go by the environment, which is why they are there.
          "--var",
          `PROOF_KEY:${key.reveal()}`,
          "--var",
          `PROOF_PREFIX:${prefix ?? ""}`,
        ],
        {
          cwd: staged,
          detached: true,
          stdio: "ignore",
          env: {
            ...process.env,
            WRANGLER_HIDE_BANNER: "true",
            // What a Hyperdrive binding reads in the local runtime, one variable for each
            // binding `wrangler.jsonc` of the Worker declares. One user each, which is
            // the shape middag-io/middag-js-framework#18 asks for and the one a Worker
            // has: a Hyperdrive configuration for each.
            CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DB_APP: database.app.reveal(),
            CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DB_FRAMEWORK: database.framework.reveal(),
          },
        },
      );

      if (!(await answering(`${worker}/ready`))) {
        throw new Error(`the Worker never answered on ${worker}`);
      }
    },

    ask,

    async numbers() {
      // Read for real, and read by the judges only to be refused: in this runtime there
      // is nothing between the Worker and the database, so there are as many connections
      // as requests and no read ever comes back old. The numbers are gathered anyway, so
      // that a run here shows the same shape of report as a run in the cloud.
      return {
        old: 0,
        reads: 0,
        connections: database === undefined ? 0 : connectionsOf(administrator, database.names),
        requests,
      };
    },

    /**
     * The times of the issue: a hundred reads and a hundred writes, measured inside the
     * Worker, where the work happens. What is timed here, from the host, would be the
     * network of whoever is running it.
     */
    async measurements(times = 100) {
      const answered = await ask(`/measure?times=${times}`);
      if (answered.status !== 200) {
        throw new Error(`the Worker answered ${answered.status} to /measure`);
      }
      return [
        measured(`a read of one row, through the transaction (${this.where})`, answered.body.reads),
        measured(
          `a write of one row, through the transaction (${this.where})`,
          answered.body.writes,
        ),
      ];
    },

    async remove(names) {
      if (names.length === 0) return;
      // The Worker holds connections to the database, and Postgres refuses to drop one
      // that somebody is connected to.
      await this.stop({ keep: false, onlyTheWorker: true });
      removeNamed({ administrator, names });
      database = undefined;
    },

    async otherConfigurations() {
      // There is no provider here, so there is no configuration of anybody else's that
      // could be pointing at this database. In the cloud this is the list the issue asks
      // for, and it is read from the account.
      return [];
    },

    /**
     * Takes the Worker away, and the folder it was built in with it.
     *
     * `keep` is for a run that went wrong: a few hundred megabytes in a temporary folder
     * are worth less than the one copy of the tree that failed to build, and a run that
     * removed it would leave nothing to look at.
     */
    async stop({ keep = false, onlyTheWorker = false } = {}) {
      if (dev !== undefined) {
        try {
          process.kill(-dev.pid, "SIGTERM");
        } catch {
          // It had already gone.
        }
        dev = undefined;
        // The connections of the Worker are not closed the moment it is killed, and the
        // database refuses to be dropped while one of them is open.
        await new Promise((then) => setTimeout(then, 1000));
      }
      if (onlyTheWorker) return;
      // Nothing was staged when `up` stopped before it started, and saying that a
      // folder is kept when there is nothing in it sends somebody to look at an empty one.
      if (keep && built) {
        console.out(`the folder the Worker was built in is kept, at ${staged}`);
        return;
      }
      if (folder === undefined) rmSync(where, { recursive: true, force: true });
    },
  };
}
