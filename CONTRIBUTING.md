# Contributing

## What you need

Node.js 22.15 or later to work here. `.nvmrc` holds `24`, which is what the CI uses. The
packages themselves accept 22.12, which is what `engines` says, and the `node-22` job of
the CI proves it; the tools do not run on 22.12, because `undici`, which the Workers plugin
of Vitest brings, reads `zlib.createZstdDecompress` when it loads and that arrived in
22.15.

```bash
npm ci
npm run check
```

`npm run check` is what the CI runs, in this order: `build`, `typecheck`, `lint`,
`format:check`, `test:coverage`, `check:packages`, `check:api`, `check:contracts` and
`check:migrations`. A pull request that does not end it with `0` is not ready.

| Command                           | What it does                                                      |
| --------------------------------- | ----------------------------------------------------------------- |
| `npm run build`                   | `tsc -b`: ESM and the types into `dist/` of each package          |
| `npm run typecheck`               | The packages, and then the tests and the example                  |
| `npm run lint`                    | ESLint                                                            |
| `npm run format` / `format:check` | Prettier                                                          |
| `npm test`                        | Builds, then Vitest in the projects `node` and `workers`          |
| `npm run test:coverage`           | The same, with Istanbul and a floor of 100% over `packages/*/src` |
| `npm run check:packages`          | `publint`, `attw`, and the packed files in an empty folder        |
| `npm run check:api`               | `packages/*/api*.md` against the public types                     |
| `npm run api:update`              | Writes those reports after a change of the public types           |
| `npm run check:contracts`         | Whether a change breaks who uses or implements these types        |
| `npm run check:migrations`        | Whether a released migration of the framework changed             |

## The shape of the repository

```text
packages/framework/        @middag-io/framework
packages/framework-hono/   @middag-io/framework-hono
examples/service/          the example, never published
scripts/boundaries.mjs     the direction of the imports
test/                      what belongs to no package
```

## Changing a public type

Adding is free, taking away is not, and there is a way between the two.

**An optional member** is added and nothing else happens. `region?: string` on an interface
that only the application writes breaks nobody: who already writes one of these still does.
Run `npm run api:update` so the report shows it, and that is the whole change. The same goes
for a new value in one of the lists `contracts/values.json` marks as able to grow, and for a
new export.

**A required member on an interface that adapters implement is a break**, even though it
looks like an addition. Everybody who already implements it stops compiling. Give it a
default and make it optional, or take the long way below.

**Deprecating** is how the long way starts. The member stays, it works, and its doc comment
says `@deprecated`, what to use instead, and from when:

```ts
export interface Store {
  /** @deprecated since 0.3 — use `read()`, which answers `undefined` instead of throwing. */
  get(key: string): string;
  read(key: string): string | undefined;
}
```

Nothing is refused: `check:contracts` sees a member that is still there. The release notes
say it, and the next MAJOR is where it goes.

**Removing** is the break. The pull request carries the label `breaking`, which a maintainer
puts on, and an entry in `UPGRADING.md` with the code before and after. The `contracts` job
refuses it without both, and the entry is what the person reading the upgrade has.

**After any of the three**, `npm run api:update` and commit the reports: they are the diff
the reviewer reads.

## The rules that the checks hold

- **The direction of the imports** is a table, in `scripts/boundaries.mjs` and in
  [AGENTS.md](./AGENTS.md). An import outside it fails the build, and so does a new
  package or example that the table does not name, a triple-slash reference to a package
  outside it, and a symbolic link, which is refused by name and never followed. What a
  workspace is comes from `workspaces` of the root manifest; a list that cannot be read,
  or is not there at all, fails the build instead of guarding nothing in silence.
- **The public surface is what `exports` lists**, and each entry is one file at the root of
  `src/`.
- **The two packages share one version.**
- **A runtime dependency is proved by the packed files.** `check:packages` installs what
  `npm pack` writes into an empty folder and compiles a consumer against it, then
  compiles it again with `@standard-schema/spec` taken away, where it has to fail. A
  check that would pass either way proves nothing.
- **What is wrong fails closed.** A missing setting, an undeclared route and an unknown
  module are refused.
- **A test runs in both runtimes.** A test that only makes sense in Node.js ends in
  `.node.test.ts`.

## Dependencies

A new dependency of a package needs its row in the table of imports. Use the newest stable
version that is at least seven days old, and commit the lock file. TypeScript is pinned
exactly, because `typescript-eslint` 8 accepts only versions below 6.1.

## Install scripts

`npm ci` only runs the `postinstall` of what `allowScripts` in `package.json` names, today
`esbuild` and the two `workerd` of the tree — `wrangler` brings one and
`@cloudflare/vitest-plugin` nests the other — each by its exact version. They are the
binary that Vitest uses and the Workers runtime. `fsevents` is named `false`, which says no
and is reviewed; a package left out is only unread. **A `npm warn install-scripts` in a
clean `npm ci` is a thing to fix**: read what changed, run
`npm install-scripts approve <name>` and take the old entry out. Any other package is a
decision for the pull request to argue, not a step to repeat.

The field is npm 11's, and Node.js 22 brings npm 10, which ignores it. The `node-22` job
installs with `npm ci --ignore-scripts` for that reason.

## Tests first

A test that fails against `main` before the change is what shows the change is needed. Say
so in the pull request.
