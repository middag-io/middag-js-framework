import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    // `test/fixtures/contracts` holds the types of a release and small pairs of files that
    // are meant to be odd: they are read by a script, never compiled into anything.
    ignores: [
      "**/dist/**",
      "**/coverage/**",
      "**/node_modules/**",
      "test/fixtures/contracts/**",
      "packages/*/api*.md",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // The scripts of the repository run in Node.js, and `globals` is not a dependency here.
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
        Request: "readonly",
        URL: "readonly",
      },
    },
  },
  {
    // The program of the proof is Node.js, like the scripts above: it reads its
    // environment, spawns `wrangler`, and asks a Worker over `fetch`. It is the host of
    // the proof and never the thing being proved, which is the Worker in `proof/*/worker`.
    files: ["proof/**/*.mjs"],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
        fetch: "readonly",
        AbortSignal: "readonly",
        setTimeout: "readonly",
        performance: "readonly",
        URL: "readonly",
      },
    },
  },
  {
    // `lib: dom` lets these compile in both packages, and neither runtime should see them.
    files: ["packages/*/src/**/*.ts"],
    rules: {
      "no-restricted-globals": [
        "error",
        { name: "window", message: "a package may not reach the browser" },
        { name: "document", message: "a package may not reach the browser" },
        { name: "localStorage", message: "a package may not reach the browser" },
        { name: "sessionStorage", message: "a package may not reach the browser" },
        { name: "process", message: "a package may not reach Node.js: read a setting instead" },
      ],
    },
  },
  {
    // The one file of a package that is a program and not a library. `framework-sql` is a
    // runner that a pipeline calls, so it reads its arguments and its environment from
    // Node.js, and leaves with a code. Everything it does is in `cli.ts`, which is a
    // library again and stays under the rule above.
    files: ["packages/framework-sql/src/program/bin.ts"],
    rules: { "no-restricted-globals": "off" },
  },
  prettier,
);
