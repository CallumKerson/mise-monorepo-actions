/**
 * The affected action, driven as a workflow drives it: inputs in, then
 * outputs, the job summary and logs out
 */
import { action, logged, setUpAction } from '../__fixtures__/core.js'
import { createMonorepo, tasks } from '../__fixtures__/monorepo.js'
import { describe, expect, it, vi } from 'vitest'
import { run } from '../affected/main.js'

vi.mock(import('@actions/core'), async () => import('../__fixtures__/core.js'))

// Each test builds a monorepo and runs real git and mise
vi.setConfig({ testTimeout: 30_000 })

const matrix = (): unknown => JSON.parse(action().outputs.matrix ?? 'null')

describe('affected', () => {
  describe('on a full run', () => {
    it('gives one entry per project that defines the gate task', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test', 'lint'),
        'docs/mise.toml': tasks('build')
      })
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(matrix()).toStrictEqual({
        include: [
          { project: 'apps/cli', tasks: '//apps/cli:test' },
          { project: 'apps/web', tasks: '//apps/web:test' }
        ]
      })
      expect(action().outputs.any).toBe('true')
    })

    it('selects projects the latest commits left alone', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test')
      })
      await repo.commit({ 'apps/web/index.ts': 'export {}\n' })
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(matrix()).toStrictEqual({
        include: [
          { project: 'apps/cli', tasks: '//apps/cli:test' },
          { project: 'apps/web', tasks: '//apps/web:test' }
        ]
      })
    })

    it('uses the gate task named first in tasks', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test', 'ci')
      })
      await setUpAction('affected', { full: 'true', tasks: 'ci artefacts' })

      await run()

      expect(matrix()).toStrictEqual({
        include: [{ project: 'apps/web', tasks: '//apps/web:ci' }]
      })
    })

    it('reads the gate task past surrounding whitespace', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test', 'ci')
      })
      await setUpAction('affected', { full: 'true', tasks: '\n  ci\n' })

      await run()

      expect(matrix()).toStrictEqual({
        include: [{ project: 'apps/web', tasks: '//apps/web:ci' }]
      })
    })

    it('uses test as the gate task when tasks is blank', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': tasks('test', 'ci') })
      await setUpAction('affected', { full: 'true', tasks: '  ' })

      await run()

      expect(matrix()).toStrictEqual({
        include: [{ project: 'apps/web', tasks: '//apps/web:test' }]
      })
    })

    it('has nothing to run when no project defines the gate task', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': tasks('build') })
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(matrix()).toStrictEqual({ include: [] })
      expect(action().outputs.any).toBe('false')
    })

    it('says it is a full run', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': tasks('test') })
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(logged('info')).toContain(
        'Full run: every project counts as changed'
      )
    })
  })

  it('fails when mise cannot read the monorepo', async () => {
    expect.hasAssertions()

    await createMonorepo({ 'mise.toml': 'monorepo_root = [\n' })
    await setUpAction('affected', { full: 'true' })

    await run()

    expect(action().failure).toMatch(/^mise tasks .* failed:/u)
    expect(action().outputs).toStrictEqual({})
  })
})
