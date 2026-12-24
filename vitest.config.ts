import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
// These two come from the test support of `framework-sql`, and not the other way round,
// because the Hyperdrive bindings have to be worked out from `TEST_POSTGRES_URL` before
// this file is read, and this file is read before anything else runs. A package that is
// removed takes them with it, and this config stops compiling until they go too.
import { coverageFloor, saidToTheWorker } from "./packages/framework-sql/test/support/needs.js";
import { controlForTheWorker, hyperdrives } from "./packages/framework-sql/test/support/where.js";

const include = ["packages/*/test/**/*.test.ts", "examples/*/test/**/*.test.ts"];

export default defineConfig({
  test: {
    // Starts the proxy in front of Postgres, which a test in the Workers runtime reaches
    // by `fetch` because it cannot open a socket of the host. With no `TEST_POSTGRES_URL`
    // it starts nothing.
    globalSetup: ["./packages/framework-sql/test/support/global-setup.ts"],
    projects: [
      {
        test: {
          name: "node",
          environment: "node",
          // `proof/` is not a workspace and is not built by `tsc -b`: the Worker of the
          // proof is compiled in the folder the packed packages are installed into, so
          // that its imports can resolve nowhere else. Its program is Node.js, and these
          // are its tests.
          include: [...include, "test/**/*.test.ts", "proof/*/test/**/*.test.ts"],
          // A file that ends in `.workers.test.ts` asks for what only that runtime has,
          // such as `cloudflare:test`, and would not even load here.
          exclude: ["**/*.workers.test.ts"],
        },
      },
      {
        plugins: [
          cloudflareTest({
            // The Worker that `SELF.fetch` reaches. Two requests of the runtime are the
            // only way to show what a connection kept between them does, and a test
            // cannot make two by itself.
            main: "./packages/framework-sql/test/fixtures/worker-main.ts",
            miniflare: {
              compatibilityDate: "2026-12-01",
              // Node.js compatibility is on by itself from the date 2026-08-04, so no
              // flag is given here and none is needed for a Postgres client to run.
              // The addresses are of `where.ts`: `DB` passes through the proxy, and
              // `DB_STRAIGHT` goes to the database itself.
              hyperdrives: hyperdrives(),
              // The D1 of the tests, which is of the runtime and of nothing else. The two
              // names above are Hyperdrive's, so this one is not called `DB` either.
              d1Databases: { D1: "framework_sql" },
              // `process.env` of the host is not read inside a Worker, and neither is
              // the folder the run started in, which is what the ports come from.
              bindings: { ...saidToTheWorker(), ...controlForTheWorker() },
            },
          }),
        ],
        test: { name: "workers", include, exclude: ["**/*.node.test.ts"] },
      },
    ],
    coverage: {
      // V8 coverage does not work in the Workers runtime.
      provider: "istanbul",
      include: ["packages/*/src/**"],
      reporter: ["text", "lcov"],
      // The floor is a promise about what ran. A machine with no database skips whole
      // files, and the code they are the only cover for counts as uncovered; holding the
      // same floor there turns `npm run check` red for a reason that is not a fault.
      // `coverageFloor` says which it is and why, and the run that relaxes it has already
      // said, by name, what it did not run. In CI the address is always there.
      thresholds: {
        lines: coverageFloor().percent,
        functions: coverageFloor().percent,
        branches: coverageFloor().percent,
        statements: coverageFloor().percent,
      },
    },
  },
});
