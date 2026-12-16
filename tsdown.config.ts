// See: https://tsdown.dev/options/config-file

import { defineConfig } from 'tsdown'

export default defineConfig({
  /*
   * An action runs dist/ as is, with no install step, so every dependency is
   * bundled into it
   */
  deps: { alwaysBundle: [/.*/] },
  // One named entry per action; each action.yml points at its entry
  entry: {
    affected: 'affected/index.ts',
    'release-draft': 'release/draft/index.ts',
    'release-plan': 'release/plan/index.ts',
    'release-prepare': 'release/prepare/index.ts',
    'release-publish': 'release/publish/index.ts'
  },
  // Keep dist/<action>.js rather than .mjs
  fixedExtension: false,
  platform: 'node',
  target: 'node24'
})
