# AGENTS.md

What this repository is, the commands, and the one table that the build holds.

## What it is

`middag-js-framework` is the MIDDAG Framework for TypeScript: an open-source base
(Apache-2.0) for services, tools and screens. Three packages are published,
`@middag-io/framework`, `@middag-io/framework-hono` and `@middag-io/framework-sql`, and they
share one version.
`examples/service` is a workspace and is never published.

The accepted design is in the issues, and in `docs/`. `0.1.0` is built issue by issue
under middag-io/middag-js-framework#1.

## Decisions that hold for every change

- The domain of an application imports only `@middag-io/framework`.
- A dependency is a parameter. There is no container, no decorator and no discovery.
- `@middag-io/framework` imports no web framework and no provider.
- What is wrong fails closed: a missing setting, an undeclared route and an unknown module
  are refused.
- The public surface is what `exports` lists, and each entry is one file at the root of
  `src/`.

## Commands

```bash
npm ci
npm run check      # build, typecheck, lint, format:check, test:coverage,
                   # check:packages, check:api, check:contracts, check:migrations
npm test           # tsc -b && vitest run, in the projects node and workers
npm run api:update # writes packages/*/api*.md after a change of the public types
```

`npm run check` also runs `check:migrations`, which is `scripts/check-migrations.mjs`.

**A `npm run check` you mean to believe starts from nothing:**

```bash
rm -rf packages/*/dist packages/*/tsconfig.tsbuildinfo && npm run check
```

A build left over from before a file moved answers for the file that is gone. A `bin`
pointing at `./dist/bin.js` passed on the machine that still held the old one, and only the
CI, which builds from nothing, said `the file does not exist`. The check ran, looked at the
wrong thing, and said yes, which is the shape of nearly every defect found here.

**Both halves, and the second is the one that catches people.** `tsc -b` decides what to
rebuild from `tsconfig.tsbuildinfo`, not from what is on disk: delete `dist` alone and it
reads the file, says everything is current, builds nothing, and the typecheck then fails on
a package that cannot find its neighbour. That was written here the short way first, and it
went red on the next command.

`npm run check` is what the CI runs, and in that order.

## A break of the public types

Two guards, and they answer different questions.

`packages/*/api*.md` is the report of the public API of each entry of `exports`, written by
api-extractor — one file per entry, `api.md` for `.` and `api-testing.md` for `./testing`.
It answers **what changed at all**, as a diff a person reads in the pull request.
`npm run check:api` fails when the file and the code have drifted; `npm run api:update`
writes it.

`scripts/check-contracts.mjs` answers **whether the change breaks somebody**. It reads the
types already published, by `npm pack`, or `test/fixtures/contracts/base` while there is no
version out, and compiles two assignments for each type: the new one where the old one went,
for who uses it, and the old one where the new one is asked, for who implements it. A
function or a class is only called, so only the first is asked of it. It turns every method
into a property with a function type first, and that step is the whole reason it finds
anything about parameters: TypeScript compares the parameters of a method leniently on
purpose, so a method that starts accepting less still looks compatible.

A generic type is held at a probe type of the check's own; a generic function keeps its
parameters through `typeof`; a type that is nominal — a class with a private member, an
interface keyed by a unique symbol — has the brand taken off both sides so the rest of its
shape can be compared, and the brands are compared apart, because gaining one takes away
everybody's ability to write one by hand. What is left out is a parameter with a constraint
and no default: the constraint names a type the check file cannot name. It **lists by name
every type it could not compare**, and each run says how many were compared and how many
were not. That list is information, not a failure; what it is not is a silence.

`contracts/values.json` holds what is not a type and is just as much a contract: the error
codes, the lists a `switch` is written against, the fields of the envelope and the names the
log adds to a line. `test/contracts-values.node.test.ts` keeps it and the code the same, in
both directions, and fails when a code is written in a shape it cannot read.

A break lands with the label `breaking` on the pull request **and** an entry in
`UPGRADING.md`. The job `contracts` of the CI refuses it without both.

## A migration that already ran

`packages/framework-sql/migrations` holds the migrations of the framework, `postgres/` and
`d1/`, and they are a contract of the same kind as the public types. `contracts/migrations.json`
holds the SHA-256 of each file and `scripts/check-migrations.mjs` reads them: a file whose
bytes changed, or that is gone, fails, and **no label lets it pass** — a database that already
ran a file cannot be asked to run it again, so there is no upgrade note that would make it
safe. A new file is not a break, and is not a silence either: it is written into that list,
the way `api.md` is written after a change of the public types.

`contracts/tables.json` holds the tables of the framework and their columns, and
`packages/framework-sql/test/tables.node.test.ts` applies the migrations to an empty database
and reads them back from `information_schema`, both ways: a column taken away is a break, and
one added without a word there is a contract that stopped describing the thing.

`postgres/0000_framework_migration.sql` is the ledger, and the one file whose row is written
**after** it ran rather than before, because until it has run there is no table to write a
row in. Every other file has its row written first, and that is what makes a second runner
fail instead of applying a file twice.

The `d1/` folder holds only `framework_environment`: on D1 the ledger is Wrangler's own
`d1_migrations`, and the name of the environment is written by `framework-sql environment-d1`
and never by a migration, because Wrangler applies one folder to the test database and to
production both.

## The direction of the imports

`scripts/boundaries.mjs` reads every file of `packages/*/src` and `examples/*/src` with
`ts.preProcessFile` and fails when an import that is not relative is outside this table. A
relative import that leaves its own tree also fails. A triple-slash
`/// <reference types="x" />` names a package as surely as an import does and is read the
same way; `/// <reference lib="dom" />` names a library of TypeScript and is not a package.

| Where                                | May import                                                                        |
| ------------------------------------ | --------------------------------------------------------------------------------- |
| `packages/framework/src/log.ts`      | `@logtape/logtape`, `@logtape/redaction`, `@standard-schema/spec`                 |
| the rest of `packages/framework`     | `@standard-schema/spec`                                                           |
| `packages/framework-hono`            | `@middag-io/framework`, `hono`, `@standard-schema/spec`                           |
| `packages/framework-sql/src/program` | the row below, and `node:crypto`, `node:fs`, `node:path`, `node:url`, `node:util` |
| the rest of `packages/framework-sql` | `@middag-io/framework`, `kysely`, `pg`, `pg-cloudflare`                           |
| `examples/service/src/domain`        | `@middag-io/framework`                                                            |
| the rest of `examples/service/src`   | the three packages, `hono`, `zod`, `@hono/node-server`                            |

`packages/framework-sql/src/program` is the program `framework-sql`, a runner a pipeline
calls: it reads its arguments, its files and its environment from Node.js, and `bin.ts` is
the one file of a package that may touch `process`. The rest of the package is the library a
service loads and sees none of it, the same way `log.ts` alone sees LogTape.

A new row is a decision, not a fix: it widens what a project depends on. A workspace with
no row is refused by name, so a package added later cannot be left unguarded by forgetting
the table. What a workspace is comes from `workspaces` of the manifest at the root, the
same list npm reads: a repository that adds a folder of workspaces gets the guard with it,
and a `packages/node_modules` that an install leaves behind is not mistaken for one. A
pattern of a shape the script cannot read is a finding, never a silence, and so is a
pattern that names no folder, which is nearly always a typo. `!packages/one` is refused
rather than read: npm takes it as an exclusion, and a guard that guessed would take a
workspace **out** of the guard on its own reading of somebody else's rule. **No list at
all — no `package.json`, one that is not JSON, or no `workspaces` in it — is a finding
too**, because without the list the script reads nothing and would answer that every
import is fine. A declared empty list is a repository that has no workspaces, and is no
finding. A row covers a workspace only when it reads the whole of its `src`; the row for
a single file, which is how `log.ts` alone sees LogTape, does not count as cover.

A symbolic link is refused by name and never followed, whether it is a workspace or sits
inside one: what it points at is outside the tree the table governs, and a walk that
follows links can also walk in a circle. A workspace whose sources live outside `src/` is
read by nobody, and the script does not say so: that is its one limit.

## Tests

- `vitest.config.ts` has two projects, `node` and `workers`, which run the same files. A
  file that ends in `.node.test.ts` runs only in `node`, and one that ends in
  `.workers.test.ts` runs only in `workers`: it asks for what only that runtime has, such
  as `cloudflare:test`, and would not load in the other. D1 is one of those things, and
  `d1Databases` of the `miniflare` options is where a test gets one.
- A test imports its package **by name**, so that `exports` is proved, and **from `src/`**,
  so that the coverage counts what the tests run. A test of one package reads the `dist/` of
  the other, so `npm test` runs `tsc -b` first.
- Coverage is Istanbul, because V8 coverage does not work in the Workers runtime. The floor
  is 100% over `packages/*/src` when every address is there, and the run that has no
  database says so by name and relaxes it.

## The proof with Hyperdrive

`proof/hyperdrive` is the proof of middag-io/middag-js-framework#27: a Worker that runs
the suites of the packages **as they were published**, and a program with `up`, `test`,
`down` and `check` around it. `npm run proof:local` runs it whole against the local
runtime, and the job `proof` of the CI runs that on every pull request.

**It is not a workspace, and that is the point.** `npm ci` at the root links every
workspace, so a `proof/` in `workspaces` would give the Worker a
`node_modules/@middag-io/framework-sql` pointing at `packages/framework-sql`, and the
proof would answer about the working tree instead of the tarball. Outside the list, the
only one it can resolve is the one it installs from the packed file. It is guarded all
the same: `eslint .` and `prettier --check .` read the whole tree, `proof/hyperdrive/worker`
is a row of the table of imports above, and the tests of the program run in the suite
under `proof/*/test/**`.

A credential reaches the program from the environment and is written nowhere: the rule,
and the guard that proves the rule held, are in `proof/hyperdrive/README.md`.

## Versions

- Pinned exactly: `typescript@6.0.3`. `typescript-eslint` 8 accepts only versions below 6.1,
  and `.github/dependabot.yml` ignores TypeScript from 6.1.
- Any other dependency: the newest stable version that is at least seven days old. Commit
  the lock file.
- `@cloudflare/vitest-plugin` is pinned exactly at `1.13.2`: it is the version that
  middag-io/middag-js-framework#2 recorded the shape of `vitest.config.ts` as tried with.
  It is the one exception to the rule of seven days, and it is written here so that the
  next person does not take it for a slip.

## Install scripts

npm does not run the `postinstall` of a dependency until the repository names it. `esbuild`
builds the binary that Vitest uses, and `workerd` is the Workers runtime itself: without
the two, `npm test` has no runtime to run in. They are named in `allowScripts` of
`package.json`, each with its exact version, so that `npm ci` on the CI approves exactly
what was approved here and nothing else.

The tree holds **two** `workerd`: the one `wrangler` brings and the one
`@cloudflare/vitest-plugin` nests under itself. Both are named. `fsevents` is named with
`false`: it is the file watcher of macOS, nothing here needs its binary, and an entry that
says no is reviewed where a silence is only unread. **An `npm ci` that prints
`npm warn install-scripts` is the field out of date with the lock file, and it is a thing
to fix, never to read past.**

When one of them changes version, the entry stops matching and npm warns. Read what
changed, then `npm install-scripts approve <name>` and remove the old entry. Approving a
package that is not one of these is a decision, not a fix: a `postinstall` runs with the
rights of whoever installs.

The field is npm 11's. Node.js 22 brings npm 10, which passes it over in silence, so the
`node-22` job of the CI installs with `npm ci --ignore-scripts`: that job builds and runs
the Node.js tests, and neither needs an install script.
