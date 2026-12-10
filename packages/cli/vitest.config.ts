import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "@duraxis/cli",
    environment: "node",
    include: ["src/**/*.spec.ts", "src/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 10_000,
    clearMocks: true,
    restoreMocks: true,
  },
});
