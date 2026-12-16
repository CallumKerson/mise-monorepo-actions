/**
 * The committed dist/ entry point runs as GitHub runs it
 */
import { createMonorepo, tasks } from '../../shared/__fixtures__/monorepo.js'
import { describe, expect, it, vi } from 'vitest'
import { runEntry } from '../../shared/__fixtures__/entry.js'

// Builds a monorepo and runs real git and mise
vi.setConfig({ testTimeout: 30_000 })

describe('committed affected entry point', () => {
  it('plans a job for the changed project', async () => {
    expect.hasAssertions()

    const repo = await createMonorepo({
      'web/index.ts': 'export {}',
      'web/mise.toml': tasks('test')
    })

    const affected = await runEntry('affected', repo.dir, { full: 'true' })

    expect({
      any: affected('any'),
      matrix: JSON.parse(affected('matrix'))
    }).toMatchObject({
      any: 'true',
      matrix: { include: [{ project: 'web', tasks: '//web:test' }] }
    })
  })
})
