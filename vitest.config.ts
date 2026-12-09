import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
  define: { __APP_VERSION__: JSON.stringify("test") },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    css: false,
    // Worker/transformers are heavy native-ish deps; never pull them in tests.
    server: { deps: { inline: ["@testing-library/user-event"] } },
    coverage: {
      provider: "v8",
      reportsDirectory: "coverage",
      // A whole-repo threshold would be noise: much of src/views is UI that the
      // jsdom suite deliberately does not drive. Gate the logic that decides
      // what an agent is shown and what it may spend.
      include: [
        "src/lib/compress.ts",
        "src/lib/steer.ts",
        "src/lib/record.ts",
        "src/lib/recordLink.ts",
      ],
      thresholds: { statements: 85, branches: 75, functions: 95, lines: 85 },
    },
  },
});
