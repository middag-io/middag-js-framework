import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/coverage/**", "**/node_modules/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // The scripts of the repository run in Node.js, and `globals` is not a dependency here.
    files: ["scripts/**/*.mjs"],
    languageOptions: { globals: { process: "readonly", console: "readonly" } },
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
  prettier,
);
