// See: https://vitest.dev/config/

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["__tests__/**/*.test.ts"],
    // Puts back each mock's own implementation after every test
    mockReset: true,
    // This config lives in .config/, so resolve paths from the repository root
    root: new URL("..", import.meta.url).pathname,
    // Puts back each stubbed environment variable after every test
    unstubEnvs: true,
  },
});
