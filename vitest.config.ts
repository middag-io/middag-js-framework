import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const include = ["packages/*/test/**/*.test.ts", "examples/*/test/**/*.test.ts"];

export default defineConfig({
  test: {
    projects: [
      { test: { name: "node", environment: "node", include: [...include, "test/**/*.test.ts"] } },
      {
        plugins: [cloudflareTest({ miniflare: { compatibilityDate: "2026-12-01" } })],
        test: { name: "workers", include, exclude: ["**/*.node.test.ts"] },
      },
    ],
    coverage: {
      // V8 coverage does not work in the Workers runtime.
      provider: "istanbul",
      include: ["packages/*/src/**"],
      reporter: ["text", "lcov"],
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 90,
        statements: 90,
      },
    },
  },
});
