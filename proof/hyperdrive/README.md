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
PROOF_DATABASE_ADMIN_URL=postgres://… \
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
| `PROOF_DATABASE_ADMIN_URL` | both       | A database that already exists, with an administrator of it                   |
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

## What `up` builds, and with what

The database of a run is built the way the `README.md` of `@middag-io/framework-sql`
tells a project to build one, with the files that were installed from the packed file and
never with anything written here:

1. the administrator makes the database `<prefix>`;
2. it runs `node_modules/@middag-io/framework-sql/users.sql`, once, which makes
   `<prefix>_owner`, `<prefix>_app`, `<prefix>_framework` and `<prefix>_across` and takes
   `connect` away from everybody else;
3. it gives the three users of the service a password made for this run;
4. the database is handed to its owner, and `node_modules/.bin/framework-sql migrate`
   applies the migrations of the framework and then those of `proof/hyperdrive/migrations`,
   with `--users apart`.

`psql` has to be on the machine: `users.sql` is a script of `psql`, with `\if` and
`\gexec` in it.

**Two things were found by doing this, and neither is the proof's to fix.**

- **`customers.across()` has no rights on a protected table.** `framework_protect` grants
  to the user of the service alone, `users.sql` grants `connect` and no more, and `force
row level security` leaves a user with no policy of its own seeing nothing. Measured on
  a database built as above: `permission denied for table memo`, for a read and for a
  write. Both suites the package publishes reach the database through that door, so
  neither can run here yet; they answer `not answered here`, by name, with the issue that
  gives the across user what it needs.
- **`users.sql`, run by a non-superuser administrator on Postgres 16 or newer, refuses
  itself.** Since 16, a role made by somebody with `CREATEROLE` has its maker as a member,
  and the check inside `users.sql` reads that as _a user of the framework belongs to
  another role_. Run as a superuser, which is what the suite of the package does, it does
  not happen. The proof is given a superuser for now.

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
- **The suites of the database**, for the reason above: both reach the database through
  `customers.across()`. What the Worker answers today is that the store opens through
  Hyperdrive from the packed package, that a table of nobody's is read through the filter,
  and that a row written with no customer named anywhere in the query comes back carrying
  the customer of the context.
- **The three defects put on purpose** that the issue asks for. They live in the staged
  folder, where a copy of the packages can be broken one at a time, and they come with the
  suites.
