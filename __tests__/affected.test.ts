/**
 * The affected action, driven as a workflow drives it: inputs in, then
 * outputs, the job summary and logs out
 */
import {
  type Monorepo,
  createMonorepo,
  tasks
} from '../__fixtures__/monorepo.js'
import { action, logged, setUpAction } from '../__fixtures__/core.js'
import { describe, expect, it, vi } from 'vitest'
import { mkdir, symlink } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { run } from '../affected/main.js'

vi.mock(import('@actions/core'), async () => import('../__fixtures__/core.js'))

// Each test builds a monorepo and runs real git and mise
vi.setConfig({ testTimeout: 30_000 })

const exec = promisify(execFile)

const matrix = (): unknown => JSON.parse(action().outputs.matrix ?? 'null')

const changedFiles = (): unknown =>
  JSON.parse(action().outputs['changed-files'] ?? 'null')

/**
 * Starts a pull request from `feature` into `main`, as actions/checkout leaves
 * it: on the branch, with `main` fetched as `origin/main`. Returns the merge
 * base, the commit the branch started from.
 */
const pullRequest = async (repo: Monorepo): Promise<string> => {
  const start = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '--quiet', '-b', 'feature')
  await repo.event('pull_request', { pull_request: { base: { ref: 'main' } } })
  return start
}

/** Moves `origin/main` on by one commit of `files`, leaving HEAD alone */
const advanceMain = async (
  repo: Monorepo,
  files: Record<string, string>
): Promise<void> => {
  await repo.git('checkout', '--quiet', 'main')
  await repo.commit(files)
  await repo.git('update-ref', 'refs/remotes/origin/main', 'main')
  await repo.git('checkout', '--quiet', 'feature')
}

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
        'Full run: every project counts as changed, as the full input is true'
      )
    })
  })

  describe('on a pull request', () => {
    it('selects only the projects its own changes affect', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test')
      })
      const start = await pullRequest(repo)
      await repo.commit({ 'apps/web/index.ts': 'export {}\n' })
      await advanceMain(repo, { 'apps/cli/index.ts': 'export {}\n' })
      await setUpAction('affected')

      await run()

      expect(action().failure).toBeUndefined()
      expect(matrix()).toStrictEqual({
        include: [{ project: 'apps/web', tasks: '//apps/web:test' }]
      })
      expect(action().outputs.base).toBe(start)
      expect(changedFiles()).toStrictEqual(['apps/web/index.ts'])
    })

    it('is a full run when it has no merge base', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test')
      })
      await pullRequest(repo)
      await repo.git('checkout', '--quiet', '--orphan', 'unrelated')
      await repo.commit({ 'README.md': '# Unrelated\n' })
      await repo.git('update-ref', 'refs/remotes/origin/main', 'unrelated')
      await repo.git('checkout', '--quiet', 'feature')
      await setUpAction('affected')

      await run()

      expect(action().failure).toBeUndefined()
      expect(matrix()).toStrictEqual({
        include: [
          { project: 'apps/cli', tasks: '//apps/cli:test' },
          { project: 'apps/web', tasks: '//apps/web:test' }
        ]
      })
      expect(action().outputs.base).toBe('')
      expect(changedFiles()).toStrictEqual([
        'apps/cli/mise.toml',
        'apps/web/mise.toml',
        'mise.toml'
      ])
    })

    it('is a full run when the full input is true', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test')
      })
      const start = await pullRequest(repo)
      await repo.git('update-ref', 'refs/remotes/origin/main', start)
      await repo.commit({ 'apps/web/index.ts': 'export {}\n' })
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(matrix()).toStrictEqual({
        include: [
          { project: 'apps/cli', tasks: '//apps/cli:test' },
          { project: 'apps/web', tasks: '//apps/web:test' }
        ]
      })
      expect(action().outputs.base).toBe('')
      expect(changedFiles()).toStrictEqual(['apps/web/index.ts'])
    })

    it('compares with origin/GITHUB_BASE_REF when the payload has no base', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test')
      })
      const start = await pullRequest(repo)
      await repo.git('update-ref', 'refs/remotes/origin/main', start)
      await repo.event('pull_request', {})
      vi.stubEnv('GITHUB_BASE_REF', 'main')
      await repo.commit({ 'apps/web/index.ts': 'export {}\n' })
      await setUpAction('affected')

      await run()

      expect(matrix()).toStrictEqual({
        include: [{ project: 'apps/web', tasks: '//apps/web:test' }]
      })
      expect(action().outputs.base).toBe(start)
    })

    it('is a full run when it names no base branch', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test')
      })
      await pullRequest(repo)
      await repo.event('pull_request', {})
      await repo.commit({ 'apps/web/index.ts': 'export {}\n' })
      await setUpAction('affected')

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs.base).toBe('')
      expect(logged('info')).toContain(
        'Full run: every project counts as changed, as the pull request names no base branch'
      )
    })
  })

  it('is a full run on a pull_request_target event', async () => {
    expect.hasAssertions()

    const repo = await createMonorepo({
      'apps/cli/mise.toml': tasks('test'),
      'apps/web/mise.toml': tasks('test')
    })
    await pullRequest(repo)
    await repo.commit({ 'apps/web/index.ts': 'export {}\n' })
    await repo.event('pull_request_target', {
      pull_request: { base: { ref: 'main' } }
    })
    await setUpAction('affected')

    await run()

    expect(matrix()).toStrictEqual({
      include: [
        { project: 'apps/cli', tasks: '//apps/cli:test' },
        { project: 'apps/web', tasks: '//apps/web:test' }
      ]
    })
    expect(action().outputs.base).toBe('')
    expect(logged('info')).toContain(
      'Full run: every project counts as changed, as a pull_request_target event is a full run'
    )
  })

  describe('with a base input', () => {
    it('compares with that revision', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test')
      })
      const start = await repo.git('rev-parse', 'HEAD')
      await repo.git('tag', 'checked')
      const before = await repo.commit({ 'apps/cli/index.ts': 'export {}\n' })
      await repo.commit({ 'apps/cli/other.ts': 'export {}\n' })
      await repo.event('push', { before })
      await setUpAction('affected', { base: 'checked' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(matrix()).toStrictEqual({
        include: [{ project: 'apps/cli', tasks: '//apps/cli:test' }]
      })
      expect(action().outputs.base).toBe(start)
      // The event's changes, not the base input's
      expect(changedFiles()).toStrictEqual(['apps/cli/other.ts'])
    })

    it('gives way to the full input', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test')
      })
      await repo.git('tag', 'checked')
      await repo.commit({ 'apps/cli/index.ts': 'export {}\n' })
      await setUpAction('affected', { base: 'checked', full: 'true' })

      await run()

      expect(matrix()).toStrictEqual({
        include: [
          { project: 'apps/cli', tasks: '//apps/cli:test' },
          { project: 'apps/web', tasks: '//apps/web:test' }
        ]
      })
      expect(action().outputs.base).toBe('')
    })

    it('is not read as an option when it starts with a dash', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': tasks('test') })
      await setUpAction('affected', { base: '--all' })

      await run()

      expect(action().failure).toBe(
        'The base input, --all, names no commit in the checkout'
      )
    })

    it('fails when the revision is not in the checkout', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': tasks('test') })
      await setUpAction('affected', { base: 'missing' })

      await run()

      expect(action().failure).toBe(
        'The base input, missing, names no commit in the checkout'
      )
      expect(action().outputs).toStrictEqual({})
    })
  })

  describe('on a push', () => {
    it('is a full run whose changed files are those since before', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test')
      })
      const before = await repo.git('rev-parse', 'HEAD')
      await repo.commit({ 'apps/web/index.ts': 'export {}\n' })
      await repo.event('push', { before })
      await setUpAction('affected')

      await run()

      expect(matrix()).toStrictEqual({
        include: [
          { project: 'apps/cli', tasks: '//apps/cli:test' },
          { project: 'apps/web', tasks: '//apps/web:test' }
        ]
      })
      expect(action().outputs.base).toBe('')
      expect(changedFiles()).toStrictEqual(['apps/web/index.ts'])
    })

    it('changes every file when before is not in the clone', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({ 'apps/web/mise.toml': tasks('test') })
      await repo.event('push', { before: '0'.repeat(40) })
      await setUpAction('affected')

      await run()

      expect(action().failure).toBeUndefined()
      expect(changedFiles()).toStrictEqual(['apps/web/mise.toml', 'mise.toml'])
    })

    it('changes every file when before is a commit the clone lacks', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({ 'apps/web/mise.toml': tasks('test') })
      await repo.event('push', {
        before: '3f786850e387550fdab836ed7e6dc881de23001b'
      })
      await setUpAction('affected')

      await run()

      expect(action().failure).toBeUndefined()
      expect(changedFiles()).toStrictEqual(['apps/web/mise.toml', 'mise.toml'])
    })
  })

  it.each(['schedule', 'workflow_dispatch'])(
    'is a full run on a %s event',
    async (eventName) => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test')
      })
      await repo.commit({ 'apps/web/index.ts': 'export {}\n' })
      await repo.event(eventName)
      await setUpAction('affected')

      await run()

      expect(matrix()).toStrictEqual({
        include: [
          { project: 'apps/cli', tasks: '//apps/cli:test' },
          { project: 'apps/web', tasks: '//apps/web:test' }
        ]
      })
      expect(action().outputs.base).toBe('')
      expect(changedFiles()).toStrictEqual([
        'apps/cli/mise.toml',
        'apps/web/index.ts',
        'apps/web/mise.toml',
        'mise.toml'
      ])
    }
  )

  describe('fails naming the fix', () => {
    it('when mise is not on PATH', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({ 'apps/web/mise.toml': tasks('test') })
      const bin = path.join(repo.dir, '..', 'bin')
      const { stdout: git } = await exec('which', ['git'])
      await mkdir(bin)
      await symlink(git.trim(), path.join(bin, 'git'))
      vi.stubEnv('PATH', bin)
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(action().failure).toBe(
        'mise is not on PATH: install it in an earlier step, such as with jdx/mise-action'
      )
      expect(action().outputs).toStrictEqual({})
    })

    it('when the checkout is shallow', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({ 'apps/web/mise.toml': tasks('test') })
      await repo.commit({ 'apps/web/index.ts': 'export {}\n' })
      const shallow = path.join(repo.dir, '..', 'shallow')
      await exec('git', [
        'clone',
        '--quiet',
        '--depth',
        '1',
        `file://${repo.dir}`,
        shallow
      ])
      vi.stubEnv('GITHUB_WORKSPACE', shallow)
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(action().failure).toBe(
        'The checkout is shallow: set fetch-depth: 0 on actions/checkout'
      )
      expect(action().outputs).toStrictEqual({})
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
