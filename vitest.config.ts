import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Tests (including generated SDKs under .tmp/) run against runtime source, never a stale dist.
    alias: {
      "@mini/sdk-runtime": fileURLToPath(new URL("./packages/sdk-runtime/src/index.ts", import.meta.url)),
    },
  },
  test: {
    include: ["{apps,packages}/*/test/**/*.test.ts"],
    // The compilation tests shell out to tsc.
    testTimeout: 60_000,
  },
});
