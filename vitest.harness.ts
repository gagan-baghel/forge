import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// No shared fixtures, store resets or transport mocks from the unit suite.
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  esbuild: { jsx: "automatic" },
  test: { environment: "jsdom", include: ["src/harness/**/*.scenario.ts*"], restoreMocks: true, unstubGlobals: true },
});
