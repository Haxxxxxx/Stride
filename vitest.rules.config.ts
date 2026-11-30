import { defineConfig } from "vitest/config";

/**
 * Security-rules tests run against the Firestore emulator, in Node (not jsdom),
 * single-threaded so the shared emulator instance is not raced.
 */
export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["tests/rules/**/*.test.ts"],
    testTimeout: 20000,
    hookTimeout: 30000,
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
  },
});
