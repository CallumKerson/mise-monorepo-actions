// See: https://tsdown.dev/options/config-file

import { type UserConfig, defineConfig } from 'tsdown'

/** What every package's bundle shares */
const bundle: UserConfig = {
  /*
   * An action runs dist/ as is, with no install step, so every dependency is
   * bundled into it
   */
  deps: { alwaysBundle: [/.*/] },
  // Keep dist/<action>.js rather than .mjs
  fixedExtension: false,
  platform: 'node',
  target: 'node24'
}

/*
 * One build per package, into its own dist/, so a package's release holds
 * only its own bundle. Each action.yml points at its named entry.
 */
export default defineConfig([
  {
    ...bundle,
    entry: { affected: 'affected/index.ts' },
    outDir: 'affected/dist'
  },
  {
    ...bundle,
    entry: {
      comment: 'release/comment/index.ts',
      plan: 'release/plan/index.ts',
      propose: 'release/propose/index.ts',
      publish: 'release/publish/index.ts',
      reconcile: 'release/reconcile/index.ts'
    },
    outDir: 'release/dist'
  }
])
