import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts", "tests/integration/**/*.test.ts", "tests/manual/**/*.test.ts"],
    testTimeout: 30_000,
    // Never let tests touch the developer's real Pi agent directory.
    env: { PI_CODING_AGENT_DIR: "/nonexistent-agentgratuity-test-dir" },
  },
});
