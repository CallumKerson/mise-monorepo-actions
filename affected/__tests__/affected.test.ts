/**
 * The affected action, driven as a workflow drives it: inputs in, then
 * outputs, the job summary and logs out
 */
import {
  type Monorepo,
  createMonorepo,
  tasks
} from '../../shared/__fixtures__/monorepo.js'
import {
  action,
  logged,
  setUpAction,
  summaryText
} from '../../shared/__fixtures__/core.js'
import { describe, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { run } from '../main.js'

vi.mock(
  import('@actions/core'),
  async () => import('../../shared/__fixtures__/core.js')
)

// Each test builds a monorepo and runs real git and mise
vi.setConfig({ testTimeout: 30_000 })

const exec = promisify(execFile)

const matrix = (): unknown => JSON.parse(action().outputs.matrix ?? 'null')

/** Each matrix entry's project and tasks, the parts most tests check */
const selected = (): { project: string; tasks: string }[] =>
  (
    matrix() as { include: { project: string; tasks: string }[] } | null
  )?.include.map(({ project, tasks: names }) => ({ project, tasks: names })) ??
  []

/** Runs each job with mise and collects the lines its tasks printed */
const runJobs = async (repo: Monorepo): Promise<string[]> => {
  const lines: string[] = []
  for (const job of selected()) {
    const { stdout } = await exec(
      'mise',
      ['run', '--raw', ...job.tasks.split(' ')],
      { cwd: repo.dir }
    )
    lines.push(...stdout.trim().split('\n'))
  }
  return lines
}

const changedFiles = (): unknown =>
  JSON.parse(action().outputs['changed-files'] ?? 'null')

const languages = (): unknown =>
  JSON.parse(action().outputs.languages ?? 'null')

/**
 * Files for a pnpm monorepo whose projects mise finds from each folder's
 * package.json, so they are `node:` projects, not `custom:` ones. `packages`
 * maps each folder to its package.json's dependencies; `files` adds or
 * overrides files, such as each project's mise.toml.
 */
const pnpmMonorepo = (
  packages: Record<string, string[]>,
  files: Record<string, string> = {}
): Record<string, string> => ({
  'mise.toml': `monorepo_root = true\n\n[monorepo]\nconfig_roots = ${JSON.stringify(Object.keys(packages))}\n\n[settings]\nexperimental = true\n`,
  'pnpm-workspace.yaml': `packages:\n${Object.keys(packages)
    .map((folder) => `  - ${folder}\n`)
    .join('')}`,
  ...Object.fromEntries(
    Object.entries(packages).flatMap(([folder, dependencies]) => [
      [
        `${folder}/package.json`,
        JSON.stringify({
          dependencies: Object.fromEntries(
            dependencies.map((name) => [name, 'workspace:*'])
          ),
          name: path.basename(folder)
        })
      ],
      [`${folder}/mise.toml`, '']
    ])
  ),
  ...files
})

/**
 * Starts a pull request from `feature` into `main`, as actions/checkout leaves
 * it: on the branch, with `main` fetched as `origin/main`. Returns the merge
 * base, the commit the branch started from.
 */
const pullRequest = async (repo: Monorepo): Promise<string> => {
  const start = await repo.git('rev-parse', 'HEAD')
  await repo.git('update-ref', 'refs/remotes/origin/main', 'main')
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
  describe.each(['true', 'false'])('gate dependencies (full=%s)', (full) => {
    it.each([
      {
        docs: '',
        expected: ['test', 'artefacts'],
        folder: 'the same folder',
        web: `${tasks('test', 'artefacts')}depends = ["test"]\n`
      },
      {
        docs: `${tasks('artefacts')}depends = ["//web:test"]\n`,
        expected: ['test'],
        folder: 'a folder without a gate',
        web: tasks('test')
      }
    ])(
      'runs the gate once when an extra in $folder depends on it',
      async ({ docs, expected, web }) => {
        expect.hasAssertions()

        const repo = await createMonorepo({
          'docs/mise.toml': docs,
          'web/mise.toml': web
        })
        await pullRequest(repo)
        await repo.commit({
          'docs/index.md': '# Docs\n',
          'web/index.ts': 'export {}\n'
        })
        await setUpAction('affected', { full, tasks: 'test artefacts' })

        await run()

        expect(action().failure).toBeUndefined()
        expect(action().outputs.any).toBe('true')

        expect(selected().map((job) => job.project)).toStrictEqual(['web'])
        await expect(runJobs(repo)).resolves.toStrictEqual(expected)
      }
    )
  })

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
      expect(selected()).toStrictEqual([
        { project: 'apps/cli', tasks: '//apps/cli:test' },
        { project: 'apps/web', tasks: '//apps/web:test' }
      ])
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

      expect(selected()).toStrictEqual([
        { project: 'apps/cli', tasks: '//apps/cli:test' },
        { project: 'apps/web', tasks: '//apps/web:test' }
      ])
    })

    it('uses the gate task named first in tasks', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test', 'ci')
      })
      await setUpAction('affected', { full: 'true', tasks: 'ci artefacts' })

      await run()

      expect(selected()).toStrictEqual([
        { project: 'apps/web', tasks: '//apps/web:ci' }
      ])
    })

    it('adds the extra tasks each project defines', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test', 'artefacts', 'pages')
      })
      await setUpAction('affected', {
        full: 'true',
        tasks: 'test pages artefacts missing'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(selected()).toStrictEqual([
        { project: 'apps/cli', tasks: '//apps/cli:test' },
        {
          project: 'apps/web',
          tasks: '//apps/web:test ::: //apps/web:pages ::: //apps/web:artefacts'
        }
      ])
    })

    it('gives no entry to a task another selected task runs', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'apps/cli/mise.toml': tasks('test', 'artefacts'),
        'apps/group/mise.toml': `[tasks.test]\ndepends = ["//apps/web:test", "//apps/cli:artefacts"]\n`,
        'apps/web/mise.toml': tasks('test', 'artefacts')
      })
      await setUpAction('affected', { full: 'true', tasks: 'test artefacts' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(selected()).toStrictEqual([
        { project: 'apps/cli', tasks: '//apps/cli:test' },
        { project: 'apps/group', tasks: '//apps/group:test' }
      ])
    })

    it('keeps a gate when the extra that would run it loses its job', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'api/mise.toml': tasks('test'),
        'group/mise.toml': '[tasks.test]\ndepends = ["//web:test"]\n',
        'web/mise.toml': `${tasks('test', 'artefacts')}depends = ["//api:test"]\n`
      })
      await setUpAction('affected', { full: 'true', tasks: 'test artefacts' })

      await run()

      expect(selected()).toStrictEqual([
        { project: 'api', tasks: '//api:test' },
        { project: 'group', tasks: '//group:test' }
      ])
    })

    it('runs every gate when extras form a cycle between folders', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'a/mise.toml': tasks('test'),
        'b/mise.toml': `${tasks('test', 'artefacts')}depends = ["//c:test", "//a:test"]\n`,
        'c/mise.toml': `${tasks('test', 'artefacts')}depends = ["//b:test"]\n`
      })
      await setUpAction('affected', { full: 'true', tasks: 'test artefacts' })

      await run()

      expect(selected()).toStrictEqual([
        { project: 'b', tasks: '//b:test ::: //b:artefacts' }
      ])
    })

    it('runs each gate once when extras form a three-folder cycle', async () => {
      expect.hasAssertions()

      const cycleTasks = (folder: string, next: string): string =>
        `[tasks.test]\nrun = "echo ${folder}"\n[tasks.artefacts]\ndepends = ["//${next}:test"]\n`
      const repo = await createMonorepo({
        'a/mise.toml': cycleTasks('a', 'b'),
        'b/mise.toml': cycleTasks('b', 'c'),
        'c/mise.toml': cycleTasks('c', 'a')
      })
      await setUpAction('affected', { full: 'true', tasks: 'test artefacts' })

      await run()

      expect(selected()).toStrictEqual([
        { project: 'a', tasks: '//a:artefacts' },
        { project: 'c', tasks: '//c:test ::: //c:artefacts' }
      ])

      const gates = await runJobs(repo)

      expect(gates.toSorted()).toStrictEqual(['a', 'b', 'c'])
    })

    it('gives no entry to a folder whose gate task is not selected', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('artefacts')
      })
      await setUpAction('affected', { full: 'true', tasks: 'test artefacts' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(selected()).toStrictEqual([
        { project: 'apps/cli', tasks: '//apps/cli:test' }
      ])
    })

    it('gives each entry a project key and its ecosystems', async () => {
      expect.hasAssertions()

      await createMonorepo(
        pnpmMonorepo(
          { 'apps/shop/web': ['util'], 'libs/util': [] },
          {
            'apps/shop/web/mise.toml': tasks('test'),
            'libs/util/mise.toml': tasks('test')
          }
        )
      )
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(matrix()).toStrictEqual({
        include: [
          {
            ecosystems: 'node',
            project: 'apps/shop/web',
            'project-key': 'apps:shop:web',
            tasks: '//apps/shop/web:test'
          },
          {
            ecosystems: 'node',
            project: 'libs/util',
            'project-key': 'libs:util',
            tasks: '//libs/util:test'
          }
        ]
      })
    })

    it('joins the ecosystems of the projects its tasks run in', async () => {
      expect.hasAssertions()

      await createMonorepo({
        ...pnpmMonorepo(
          { 'apps/web': [] },
          {
            'apps/web/mise.toml':
              '[tasks.test]\ndepends = ["//tools:build"]\nrun = "echo test"\n',
            'tools/mise.toml': tasks('build')
          }
        ),
        'mise.toml':
          'monorepo_root = true\n\n[monorepo]\nconfig_roots = ["apps/web", "tools"]\n\n[monorepo.projects."custom:tools"]\nroot = "tools"\n\n[settings]\nexperimental = true\n'
      })
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(matrix()).toStrictEqual({
        include: [
          {
            ecosystems: 'custom-node',
            project: 'apps/web',
            'project-key': 'apps:web',
            tasks: '//apps/web:test'
          }
        ]
      })
    })

    it('lists every project in the job summary', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test')
      })
      await setUpAction('affected', { full: 'true' })

      await run()

      await expect(summaryText()).resolves.toBe(
        [
          '## 2 affected projects',
          '',
          'Full run: every project counts as changed, as the full input is true.',
          '',
          '<details><summary>Show all</summary>',
          '',
          '| Project |',
          '| --- |',
          '| `apps/cli` |',
          '| `apps/web` |',
          '',
          '</details>',
          ''
        ].join('\n')
      )
    })

    it('reads the gate task past surrounding whitespace', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test', 'ci')
      })
      await setUpAction('affected', { full: 'true', tasks: '\n  ci\n' })

      await run()

      expect(selected()).toStrictEqual([
        { project: 'apps/web', tasks: '//apps/web:ci' }
      ])
    })

    it('uses test as the gate task when tasks is blank', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': tasks('test', 'ci') })
      await setUpAction('affected', { full: 'true', tasks: '  ' })

      await run()

      expect(selected()).toStrictEqual([
        { project: 'apps/web', tasks: '//apps/web:test' }
      ])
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

  describe('checks every project has the gate task', () => {
    it('fails naming each project without it', async () => {
      expect.hasAssertions()

      await createMonorepo(
        pnpmMonorepo(
          { 'apps/cli': [], 'apps/docs': [], 'apps/web': [] },
          {
            'apps/cli/mise.toml': tasks('lint'),
            'apps/web/mise.toml': tasks('test')
          }
        )
      )
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(action().failure).toBe(
        'These projects have no test task: node:cli (apps/cli), node:docs (apps/docs). Give each one a test task and check that config_roots loads its mise config, or set require-task: false.'
      )
      expect(action().outputs).toStrictEqual({})
    })

    it('checks nothing when require-task is false', async () => {
      expect.hasAssertions()

      await createMonorepo({
        ...pnpmMonorepo(
          { 'apps/cli': [], 'apps/web': [] },
          {
            'apps/web/mise.toml': tasks('test'),
            'tools/mise.toml': tasks('test')
          }
        ),
        'mise.toml':
          'monorepo_root = true\n\n[monorepo]\nconfig_roots = ["apps/*", "tools"]\n\n[settings]\nexperimental = true\n'
      })
      await setUpAction('affected', { full: 'true', 'require-task': 'false' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(selected()).toStrictEqual([
        { project: 'apps/web', tasks: '//apps/web:test' },
        { project: 'tools', tasks: '//tools:test' }
      ])
    })

    it('fails when config_roots misses a library that an app depends on', async () => {
      expect.hasAssertions()

      await createMonorepo(
        pnpmMonorepo(
          { 'apps/web': ['util'], 'libs/util': [] },
          {
            'apps/web/mise.toml': tasks('test'),
            'libs/util/mise.toml': tasks('test'),
            'mise.toml':
              'monorepo_root = true\n\n[monorepo]\nconfig_roots = ["apps/*"]\n\n[settings]\nexperimental = true\n'
          }
        )
      )
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(action().failure).toBe(
        'These projects have no test task: node:util (libs/util). Give each one a test task and check that config_roots loads its mise config, or set require-task: false.'
      )
      expect(action().outputs).toStrictEqual({})
    })

    it('runs both gates in one job when only the library changes', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo(
        pnpmMonorepo(
          { 'apps/web': ['util'], 'libs/util': [] },
          {
            'apps/web/mise.toml':
              '[tasks.test]\nrun = "echo web"\ndepends = ["//libs/util:test"]\n',
            'libs/util/mise.toml': '[tasks.test]\nrun = "echo util"\n'
          }
        )
      )
      await pullRequest(repo)
      await repo.commit({ 'libs/util/index.js': 'export {}\n' })
      await setUpAction('affected', { 'require-task': 'true' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(selected()).toStrictEqual([
        { project: 'apps/web', tasks: '//apps/web:test' }
      ])
      await expect(runJobs(repo)).resolves.toStrictEqual(['util', 'web'])
    })

    it('exempts custom projects', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'apps/web/mise.toml': tasks('test'),
        'docs/mise.toml': tasks('build')
      })
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(selected()).toStrictEqual([
        { project: 'apps/web', tasks: '//apps/web:test' }
      ])
    })
  })

  describe('plans folders that are no project', () => {
    it('gives each folder with the gate task its own entry', async () => {
      expect.hasAssertions()

      await createMonorepo({
        ...pnpmMonorepo(
          { 'apps/web': [] },
          {
            'apps/web/mise.toml': tasks('test'),
            'scripts/mise.toml': tasks('test'),
            'tools/mise.toml': tasks('test', 'lint')
          }
        ),
        'mise.toml':
          'monorepo_root = true\n\n[monorepo]\nconfig_roots = ["apps/*", "scripts", "tools"]\n\n[settings]\nexperimental = true\n'
      })
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(matrix()).toStrictEqual({
        include: [
          {
            ecosystems: 'node',
            project: 'apps/web',
            'project-key': 'apps:web',
            tasks: '//apps/web:test'
          },
          {
            ecosystems: '',
            project: 'scripts',
            'project-key': 'scripts',
            tasks: '//scripts:test'
          },
          {
            ecosystems: '',
            project: 'tools',
            'project-key': 'tools',
            tasks: '//tools:test'
          }
        ]
      })
    })
  })

  describe('plans a gate task only folders that are no project define', () => {
    it('gives the folder an entry', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'apps/web/mise.toml': tasks('build'),
        'mise.toml':
          'monorepo_root = true\n\n[monorepo]\nconfig_roots = ["apps/web", "tools"]\n\n[monorepo.projects."custom:apps/web"]\nroot = "apps/web"\n\n[settings]\nexperimental = true\n',
        'tools/mise.toml': tasks('test')
      })
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(selected()).toStrictEqual([
        { project: 'tools', tasks: '//tools:test' }
      ])
    })

    it('lists the folder and why in the job summary', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/web/mise.toml': tasks('test'),
        'mise.toml':
          'monorepo_root = true\n\n[monorepo]\nconfig_roots = ["apps/web", "tools"]\n\n[monorepo.projects."custom:apps/web"]\nroot = "apps/web"\n\n[settings]\nexperimental = true\n',
        'tools/mise.toml': tasks('test')
      })
      const start = await pullRequest(repo)
      await repo.commit({ 'tools/run.sh': 'echo\n' })
      await setUpAction('affected')

      await run()

      expect(selected()).toStrictEqual([
        { project: 'apps/web', tasks: '//apps/web:test' },
        { project: 'tools', tasks: '//tools:test' }
      ])
      await expect(summaryText()).resolves.toBe(
        [
          '## 1 affected project and 1 other folder',
          '',
          `Comparing with ${start}, the merge base with origin/main.`,
          '',
          '> [!NOTE]',
          '> **Every project is affected**, because the following file affects all projects:',
          '>',
          '> - `tools/run.sh`',
          '',
          '<details><summary>Show all</summary>',
          '',
          '| Project | Changed files |',
          '| --- | --- |',
          '| `apps/web` |  |',
          '| `tools` (no project) | `tools/run.sh` |',
          '',
          '</details>',
          ''
        ].join('\n')
      )
    })
  })

  it('lists a folder that is no project under its affected dependency', async () => {
    expect.hasAssertions()

    const repo = await createMonorepo({
      'apps/web/mise.toml': tasks('test'),
      'mise.toml':
        'monorepo_root = true\n\n[monorepo]\nconfig_roots = ["apps/web", "tools"]\n\n[monorepo.projects."custom:apps/web"]\nroot = "apps/web"\n\n[settings]\nexperimental = true\n',
      'tools/mise.toml': `${tasks('test')}depends = ["//apps/web:test"]\n`
    })
    await pullRequest(repo)
    await repo.commit({ 'apps/web/index.ts': 'export {}\n' })
    await setUpAction('affected')

    await run()

    await expect(summaryText()).resolves.toContain(
      '| `tools` (no project) |  | `apps/web` |'
    )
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
      expect(selected()).toStrictEqual([
        { project: 'apps/web', tasks: '//apps/web:test' }
      ])
      expect(action().outputs.base).toBe(start)
      expect(changedFiles()).toStrictEqual(['apps/web/index.ts'])
    })

    it('lists why each affected project is affected in the job summary', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo(
        pnpmMonorepo(
          { 'apps/cli': [], 'apps/web': ['util'], 'libs/util': [] },
          {
            'apps/cli/mise.toml': tasks('test'),
            'apps/web/mise.toml': tasks('test'),
            'libs/util/mise.toml': tasks('test')
          }
        )
      )
      const start = await pullRequest(repo)
      await repo.commit({
        'libs/util/index.ts': 'export {}\n',
        'libs/util/types.ts': 'export {}\n'
      })
      await setUpAction('affected')

      await run()

      expect(action().failure).toBeUndefined()
      await expect(summaryText()).resolves.toBe(
        [
          '## 2 affected projects',
          '',
          `Comparing with ${start}, the merge base with origin/main.`,
          '',
          '```mermaid',
          'graph LR',
          '  p0["libs/util<br>2 files changed"]',
          '  p1["apps/web"]',
          '  p0 --> p1',
          '```',
          '',
          '| Project | Changed files | Depends on |',
          '| --- | --- | --- |',
          '| `apps/web` |  | `libs/util` |',
          '| `libs/util` | `libs/util/index.ts`<br>`libs/util/types.ts` |  |',
          ''
        ].join('\n')
      )
    })

    it('shortens a long list of changed files in the job summary', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test')
      })
      const start = await pullRequest(repo)
      await repo.commit({
        'apps/web/a.ts': '',
        'apps/web/b.ts': '',
        'apps/web/c.ts': '',
        'apps/web/d.ts': '',
        'apps/web/e.ts': ''
      })
      await setUpAction('affected')

      await run()

      await expect(summaryText()).resolves.toBe(
        [
          '## 1 affected project',
          '',
          `Comparing with ${start}, the merge base with origin/main.`,
          '',
          '| Project | Changed files |',
          '| --- | --- |',
          '| `apps/web` | `apps/web/a.ts`<br>`apps/web/b.ts`<br>`apps/web/c.ts`<br>+2 more |',
          ''
        ].join('\n')
      )
    })

    it('lists files that affect every project once in the job summary', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo(
        pnpmMonorepo(
          { 'apps/web': ['util'], 'libs/util': [] },
          {
            'apps/web/mise.toml': tasks('test'),
            'libs/util/mise.toml': tasks('test')
          }
        )
      )
      const start = await pullRequest(repo)
      await repo.commit({ 'one.sh': 'echo\n', 'two.sh': 'echo\n' })
      await setUpAction('affected')

      await run()

      await expect(summaryText()).resolves.toBe(
        [
          '## 2 affected projects',
          '',
          `Comparing with ${start}, the merge base with origin/main.`,
          '',
          '> [!NOTE]',
          '> **Every project is affected**, because the following files affect all projects:',
          '>',
          '> - `one.sh`',
          '> - `two.sh`',
          '',
          '<details><summary>Show all</summary>',
          '',
          '| Project | Depends on |',
          '| --- | --- |',
          '| `apps/web` | `libs/util` |',
          '| `libs/util` |  |',
          '',
          '</details>',
          ''
        ].join('\n')
      )
    })

    it('lists changed files outside a project that affect it in the job summary', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo(
        pnpmMonorepo(
          { 'apps/cli': [], 'apps/web': [] },
          {
            'apps/cli/mise.toml': `include = ["../../toolsets/node.toml"]\n\n${tasks('test')}`,
            'apps/web/mise.toml': tasks('test'),
            'toolsets/node.toml': '[env]\nLEVEL = "1"\n'
          }
        )
      )
      const start = await pullRequest(repo)
      await repo.commit({ 'toolsets/node.toml': '[env]\nLEVEL = "2"\n' })
      await setUpAction('affected')

      await run()

      expect(action().failure).toBeUndefined()
      await expect(summaryText()).resolves.toBe(
        [
          '## 1 affected project',
          '',
          `Comparing with ${start}, the merge base with origin/main.`,
          '',
          '| Project | Changed files |',
          '| --- | --- |',
          '| `apps/cli` | `toolsets/node.toml` |',
          ''
        ].join('\n')
      )
    })

    it('lists a changed workspace manifest in the job summary', async () => {
      expect.hasAssertions()

      const files = pnpmMonorepo(
        { 'apps/web': [] },
        { 'apps/web/mise.toml': tasks('test') }
      )
      const repo = await createMonorepo(files)
      const start = await pullRequest(repo)
      await repo.commit({
        'pnpm-workspace.yaml': `${files['pnpm-workspace.yaml']}# changed\n`
      })
      await setUpAction('affected')

      await run()

      await expect(summaryText()).resolves.toBe(
        [
          '## 1 affected project',
          '',
          `Comparing with ${start}, the merge base with origin/main.`,
          '',
          '| Project | Changed files |',
          '| --- | --- |',
          '| `apps/web` | `pnpm-workspace.yaml` |',
          ''
        ].join('\n')
      )
    })

    it('says in the job summary when no project is affected', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({ 'apps/web/mise.toml': tasks('test') })
      const start = await pullRequest(repo)
      await setUpAction('affected')

      await run()

      await expect(summaryText()).resolves.toBe(
        [
          '## 0 affected projects',
          '',
          `Comparing with ${start}, the merge base with origin/main.`,
          ''
        ].join('\n')
      )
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
      expect(selected()).toStrictEqual([
        { project: 'apps/cli', tasks: '//apps/cli:test' },
        { project: 'apps/web', tasks: '//apps/web:test' }
      ])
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
      await pullRequest(repo)
      await repo.commit({ 'apps/web/index.ts': 'export {}\n' })
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(selected()).toStrictEqual([
        { project: 'apps/cli', tasks: '//apps/cli:test' },
        { project: 'apps/web', tasks: '//apps/web:test' }
      ])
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
      await repo.event('pull_request', {})
      vi.stubEnv('GITHUB_BASE_REF', 'main')
      await repo.commit({ 'apps/web/index.ts': 'export {}\n' })
      await setUpAction('affected')

      await run()

      expect(selected()).toStrictEqual([
        { project: 'apps/web', tasks: '//apps/web:test' }
      ])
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

    expect(selected()).toStrictEqual([
      { project: 'apps/cli', tasks: '//apps/cli:test' },
      { project: 'apps/web', tasks: '//apps/web:test' }
    ])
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
      expect(selected()).toStrictEqual([
        { project: 'apps/cli', tasks: '//apps/cli:test' }
      ])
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

      expect(selected()).toStrictEqual([
        { project: 'apps/cli', tasks: '//apps/cli:test' },
        { project: 'apps/web', tasks: '//apps/web:test' }
      ])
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

      expect(selected()).toStrictEqual([
        { project: 'apps/cli', tasks: '//apps/cli:test' },
        { project: 'apps/web', tasks: '//apps/web:test' }
      ])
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

      expect(selected()).toStrictEqual([
        { project: 'apps/cli', tasks: '//apps/cli:test' },
        { project: 'apps/web', tasks: '//apps/web:test' }
      ])
      expect(action().outputs.base).toBe('')
      expect(changedFiles()).toStrictEqual([
        'apps/cli/mise.toml',
        'apps/web/index.ts',
        'apps/web/mise.toml',
        'mise.toml'
      ])
    }
  )

  describe('event changes', () => {
    it.each([
      ['pull_request', 'true'],
      ['pull_request', 'false'],
      ['push', 'true'],
      ['push', 'false']
    ])(
      'includes rename and deletion paths on %s with diff.renames=%s',
      async (event, renames) => {
        expect.hasAssertions()

        const repo = await createMonorepo({
          'apps/web/change.go': 'package example',
          'apps/web/gone.py': 'print("old")',
          'apps/web/mise.toml': tasks('test'),
          'apps/web/move.ts': 'export {}',
          'docs/README.md': 'Docs'
        })
        const base =
          event === 'pull_request'
            ? await pullRequest(repo)
            : await repo.git('rev-parse', 'HEAD')
        if (event === 'push') {
          await repo.event('push', { before: base })
        }
        await repo.git('config', 'diff.renames', renames)
        await repo.git('mv', 'apps/web/move.ts', 'docs/move.ts')
        await repo.git('mv', 'apps/web/change.go', 'apps/web/change.txt')
        await repo.git('rm', 'apps/web/gone.py')
        await repo.git('commit', '-m', 'refactor: move files')
        // Use HEAD as the planning base, or override it with a full run. The
        // Event diff must still describe the changes between base and HEAD.
        await setUpAction('affected', { base: 'HEAD', full: renames })

        await run()

        expect(action().failure).toBeUndefined()
        expect(changedFiles()).toStrictEqual([
          'apps/web/change.go',
          'apps/web/change.txt',
          'apps/web/gone.py',
          'apps/web/move.ts',
          'docs/move.ts'
        ])
        expect(languages()).toStrictEqual([
          'go',
          'javascript-typescript',
          'python'
        ])
      }
    )
  })

  describe('languages', () => {
    it("names the CodeQL languages of a pull request's changes", async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/cli/mise.toml': tasks('test'),
        'apps/web/mise.toml': tasks('test')
      })
      await repo.commit({ 'apps/cli/main.go': 'package main\n' })
      await pullRequest(repo)
      await repo.commit({
        'apps/cli/tool.py': 'pass\n',
        'apps/web/App.tsx': 'export {}\n',
        'apps/web/index.mjs': 'export {}\n'
      })
      await setUpAction('affected')

      await run()

      expect(action().failure).toBeUndefined()
      expect(languages()).toStrictEqual(['javascript-typescript', 'python'])
    })

    it.each([
      '.github/workflows/ci.yaml',
      '.github/workflows/release.yml',
      '.github/actions/setup/action.yml',
      'affected/action.yaml'
    ])('includes actions when %s changes', async (file) => {
      expect.hasAssertions()

      const repo = await createMonorepo({ 'apps/web/mise.toml': tasks('test') })
      await pullRequest(repo)
      await repo.commit({ [file]: 'name: x\n' })
      await setUpAction('affected')

      await run()

      expect(languages()).toStrictEqual(['actions'])
    })

    it('names none for manifests, config, lockfiles and docs', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({ 'apps/web/mise.toml': tasks('test') })
      await pullRequest(repo)
      await repo.commit({
        '.github/renovate.yaml': 'x: 1\n',
        'Cargo.lock': '\n',
        'apps/web/mise.toml': tasks('test', 'lint'),
        'apps/web/package.json': '{}\n',
        'docs/README.md': '# Docs\n'
      })
      await setUpAction('affected')

      await run()

      expect(action().failure).toBeUndefined()
      expect(languages()).toStrictEqual([])
    })

    it.each([
      ['build.gradle.kts', 'java-kotlin'],
      ['site/index.html', 'javascript-typescript'],
      ['site/old.htm', 'javascript-typescript'],
      ['gem/tool.gemspec', 'ruby']
    ])('names the language of %s', async (file, language) => {
      expect.hasAssertions()

      const repo = await createMonorepo({ 'apps/web/mise.toml': tasks('test') })
      await pullRequest(repo)
      await repo.commit({ [file]: '\n' })
      await setUpAction('affected')

      await run()

      expect(languages()).toStrictEqual([language])
    })

    it("names a push's languages from its changes since before", async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/cli/main.go': 'package main\n',
        'apps/web/mise.toml': tasks('test')
      })
      const before = await repo.git('rev-parse', 'HEAD')
      await repo.commit({ 'apps/web/lib.rs': '\n' })
      await repo.event('push', { before })
      await setUpAction('affected')

      await run()

      expect(languages()).toStrictEqual(['rust'])
    })
  })

  describe('disable-tools', () => {
    it('lists the tools from the file disable-tools-file names', async () => {
      expect.hasAssertions()

      await createMonorepo({
        '.config/lint.toml': [
          '[tools]',
          'ruff = { version = "0.17.6", lazy = true }',
          '"aqua:oxc-project/oxc/oxfmt" = "0.79.0"',
          'typos = "1.53.0"',
          ''
        ].join('\n'),
        'apps/web/mise.toml': tasks('test')
      })
      await setUpAction('affected', {
        'disable-tools-file': '.config/lint.toml',
        full: 'true'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs['disable-tools']).toBe(
        'ruff,aqua:oxc-project/oxc/oxfmt,typos'
      )
    })

    it('is empty when no file is named', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': tasks('test') })
      await setUpAction('affected', { full: 'true' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs['disable-tools']).toBe('')
    })

    it('fails when the named file is not in the checkout', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': tasks('test') })
      await setUpAction('affected', {
        'disable-tools-file': '.config/lint.toml',
        full: 'true'
      })

      await run()

      expect(action().failure).toBe(
        'The disable-tools-file input, .config/lint.toml, is no file in the checkout'
      )
    })

    it('fails naming the file and input when the file is not TOML', async () => {
      expect.hasAssertions()

      await createMonorepo({
        '.config/lint.toml': '[tools\n',
        'apps/web/mise.toml': tasks('test')
      })
      await setUpAction('affected', {
        'disable-tools-file': '.config/lint.toml',
        full: 'true'
      })

      await run()

      expect(action().failure).toMatch(
        /^The disable-tools-file input, \.config\/lint\.toml, is no valid TOML:/u
      )
    })

    it('fails on a missing file before checking the projects', async () => {
      expect.hasAssertions()

      await createMonorepo(pnpmMonorepo({ 'apps/web': [] }))
      await setUpAction('affected', {
        'disable-tools-file': '.config/lint.toml',
        full: 'true'
      })

      await run()

      expect(action().failure).toBe(
        'The disable-tools-file input, .config/lint.toml, is no file in the checkout'
      )
    })
  })

  describe('fails naming the fix', () => {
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
