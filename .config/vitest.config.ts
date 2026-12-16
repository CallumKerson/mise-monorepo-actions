// See: https://vitest.dev/config/

import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Puts back each mock's own implementation after every test
    mockReset: true,
    projects: [
      { test: { include: ['__tests__/**/*.test.ts'], name: 'root' } },
      { test: { include: ['shared/__tests__/**/*.test.ts'], name: 'shared' } },
      {
        test: { include: ['affected/__tests__/**/*.test.ts'], name: 'affected' }
      },
      { test: { include: ['release/__tests__/**/*.test.ts'], name: 'release' } }
    ],
    // This config lives in .config/, so resolve paths from the repository root
    root: new URL('..', import.meta.url).pathname,
    // Puts back each stubbed environment variable after every test
    unstubEnvs: true
  }
})
