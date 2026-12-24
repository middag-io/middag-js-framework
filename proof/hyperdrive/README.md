# The proof with Hyperdrive

What `middag-io/middag-js-framework#27` asks for: a Worker that runs the suites of the
packages **as they were published**, against a real Hyperdrive and a real database, and a
program that makes everything it needs, measures, and takes it all away again.

It is private, it is never published, and it is run by hand before a release that changes
the client of the database.

## Why this folder is not a workspace

`npm ci` at the root links every workspace: a `proof/` listed in `workspaces` would get a
`node_modules/@middag-io/framework-sql` pointing at `packages/framework-sql`, and the
Worker would then resolve its imports against the working tree. The issue asks for the
opposite — the packages come from the packed files — and a green answer about the wrong
files is the shape of nearly every defect found in this repository.

Outside the workspaces, the only `@middag-io/framework-sql` the Worker can resolve is the
one `up` installs from the tarball. Nothing is unguarded by being out here:

- `eslint .` and `prettier --check .` read the whole tree;
- `scripts/boundaries.mjs` reads each row of its table by folder, and `proof/hyperdrive/worker`
  is a row: the Worker may name only the published packages, and a relative import that
  leaves its folder is refused — which is what would happen if somebody reached into
  `packages/` from here;
- the tests of the program run in the suite, under `proof/*/test/**`;
- `npm run proof:local` runs the program whole, in CI, on every pull request.

What is **not** guarded: the program is `.mjs`, so the table of imports does not read it.
It is the host of the proof — it runs from the repository, spawns `wrangler` and asks the
Worker over HTTP — and it is never the thing being proved.

## Running it

```bash
PROOF_PREFIX=proofone \
PROOF_KEY=a-key-long-enough-to-be-one \
PROOF_DATABASE_OWNER_URL=postgres://… \
npm run proof:local
```

| Step    | What it does                                                                                                                                                                                 |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `up`    | Stops if anything with the prefix is already there, makes the table of the run with invented data, stages and builds the Worker, and ends only when a hundred requests in a row are accepted |
| `test`  | The suites, from inside the Worker; the two checks the proof makes of itself; the times                                                                                                      |
| `down`  | Removes the exact names this run made, and lists what it did not                                                                                                                             |
| `check` | What is left anywhere, which has to be nothing. Its output is what goes into the issue                                                                                                       |
| `whole` | The four in order, in one run. `npm run proof:local` is this one                                                                                                                             |

## What it is given, and what it never writes

Everything comes from the environment and nothing has a value by default. A proof that
ran against a database somebody forgot they were pointing at is not a proof, and the
address of the last one is the easiest default to write by mistake.

| Name                       | Where      | What                                                                          |
| -------------------------- | ---------- | ----------------------------------------------------------------------------- |
| `PROOF_PREFIX`             | both       | The one prefix every name of the run starts with                              |
| `PROOF_KEY`                | both       | The key that closes every route of the Worker                                 |
| `PROOF_DATABASE_OWNER_URL` | both       | A database that already exists, with an administrator of it                   |
| `PROOF_CLOUDFLARE_ACCOUNT` | cloud only | The account the Hyperdrive configurations are made in                         |
| `PROOF_CLOUDFLARE_TOKEN`   | cloud only | A token of that account                                                       |
| `PROOF_PORT`               | neither    | Optional: the port of the local Worker, which otherwise comes from the folder |

A local run is not asked for an account: asking for a token where it is not used is how a
real one ends up somewhere nobody is watching.

**A credential is read, used, and never written.** It is held in a box whose `toString`,
`toJSON` and `inspect` all answer `<hidden>`, so a template literal, a `JSON.stringify`
and a `console.log` of the object around it give the mark and not the value. Every line
the program writes passes a second guard that looks for the bytes of each credential; a
line that carries one is written with the mark in its place **and the run fails**, because
a program that tried to print a credential is a program to fix before it is pointed at
anything real.

A credential of fewer than twelve characters is refused where it is read. This was
measured: a run given `PROOF_KEY=k` wrote `up ma<hidden>es nothing`, because every `k` of
every line was the credential.

The address of the database reaches `pg` and the environment of `wrangler dev`. It is
never a command line and never a file. The key of the run is made for the run, and is the
one value passed to `wrangler dev` as a `--var`.

## The two checks the proof makes of itself

Without them the green answers prove nothing: a run that never reached Hyperdrive answers
green for the same reason as one that did — the queries worked.

1. **With the cache on, a read after a write has to come back old.** In the trial of
   2026-12-22, 39 of 40 did with the cache on, and none did with it off.
2. **The connections of the database have to be fewer than the requests**, counted by the
   database itself and never by what the Worker believes it opened.

**Neither can be answered in the local runtime**, and that is why they are written down:
there is no query cache here, and each context opens a connection of its own. They answer
`not answered here`, by name, and the verdict of a local run is `not proved here` — never
`proved`, however green everything else was.

## What is not here yet

- **The place `cloud`.** It is the run that needs an account, and a maintainer approves
  the resources of it first. The program says so and leaves, instead of pretending.
- **The suites of the database.** `@middag-io/framework-sql` exports no way to open a
  store: every test in this repository reaches into `src/` for `openPostgres`, which a
  package installed from npm does not have. `middag-io/middag-js-framework#18` is what
  exports it, and the suites of #15, #17 and #20 arrive here through
  `@middag-io/framework-sql/testing` when it has. What the Worker answers today is that
  the packed packages are the ones it imports, and that the `testing` entry resolves
  inside a Worker — which is the thing those suites will arrive by.
