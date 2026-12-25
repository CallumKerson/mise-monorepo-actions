/**
 * The release/plan action, driven as a workflow drives it: a fixture monorepo
 * and a fake GitHub repository in, then outputs and logs out
 */
import { action, logged, setUpAction } from '../../shared/__fixtures__/core.js'
import { describe, expect, it, vi } from 'vitest'
import { readFile, readdir } from 'node:fs/promises'
import { capture } from '../../shared/exec.js'
import { createGitHub } from '../__fixtures__/github.js'
import { createMonorepo } from '../../shared/__fixtures__/monorepo.js'
import path from 'node:path'
import { run } from '../plan/main.js'

vi.mock(
  import('@actions/core'),
  async () => import('../../shared/__fixtures__/core.js')
)

// Each test builds a monorepo and runs real git and mise
vi.setConfig({ testTimeout: 30_000 })

const releases = (): unknown => JSON.parse(action().outputs.releases ?? 'null')

/**
 * A project's mise.toml whose `next-version` prints `version`, and whose
 * `prepare-release` does nothing
 */
const releaseTasks = (version: string): string =>
  `[tasks.next-version]\nrun = "echo ${version}"\n\n[tasks.prepare-release]\nrun = "true"\n`

/**
 * A project's mise.toml whose `next-version` prints `version` and records the
 * `RELEASE_*` variables it got: `release.env` holds every one but
 * `RELEASE_PATHS`, which `paths.txt` holds as it is
 */
const recordingTasks = (version: string): string =>
  [
    '[tasks.next-version]',
    `run = "env | grep ^RELEASE_ | grep -v ^RELEASE_PATHS= | sort > release.env && printf %s \\"$RELEASE_PATHS\\" > paths.txt && echo ${version}"`,
    '',
    '[tasks.prepare-release]',
    'run = "true"',
    ''
  ].join('\n')

/**
 * A root mise config whose projects are `custom:<folder>` for each folder in
 * `projects`, depending on the folders it maps to, plus `root` as the root
 * project's own config when given
 */
const graphConfig = (projects: Record<string, string[]>, root = ''): string =>
  [
    `monorepo_root = true\n\n[monorepo]\nconfig_roots = ${JSON.stringify(Object.keys(projects))}\n`,
    ...(root === '' ? [] : ['[monorepo.projects."custom:root"]\nroot = "."\n']),
    ...Object.entries(projects).map(
      ([folder, dependencies]) =>
        `[monorepo.projects."custom:${folder}"]\nroot = "${folder}"\ndepends_add = ${JSON.stringify(dependencies.map((dependency) => `custom:${dependency}`))}\n`
    ),
    '[settings]\nexperimental = true\n',
    root
  ].join('\n')

/** The `RELEASE_*` variables, but `RELEASE_PATHS`, a recording task got */
const recorded = async (dir: string): Promise<Record<string, string>> =>
  Object.fromEntries(
    (await readFile(path.join(dir, 'release.env'), 'utf8'))
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => line.split(/[=](?<value>.*)/u, 2) as [string, string])
  )

/** A package with a deps provider that runs before its tasks */
const depsProject = `${releaseTasks('1.2.0')}\n[deps.codegen]\nauto = true\nsources = ["mise.toml"]\noutputs = ["generated"]\nrun = "touch generated"\n`

/** Whether this mise has the `deps.auto` setting, new in 2026.12.16 */
const hasDepsAuto = await capture('mise', ['settings', 'get', 'deps.auto'], {
  cwd: import.meta.dirname
}).then(
  () => true,
  () => false
)

describe('release/plan', () => {
  it('needs no GitHub access when there are no packages', async () => {
    expect.hasAssertions()

    await createMonorepo({ 'docs/mise.toml': '' })
    await createGitHub()
    await setUpAction('release/plan', { token: 'unused-token' })

    await run()

    expect(action().failure).toBeUndefined()
    expect(releases()).toStrictEqual([])
  })

  it('lists each package whose next-version prints a version', async () => {
    expect.hasAssertions()

    await createMonorepo({ 'apps/web/mise.toml': releaseTasks('1.2.0') })
    await createGitHub()
    await setUpAction('release/plan', { token: 'test-token' })

    await run()

    expect(action().failure).toBeUndefined()
    expect(releases()).toStrictEqual([
      { package: 'web', root: 'apps/web', version: '1.2.0' }
    ])
  })

  it.each(['1.2.3-rc.1+build.5', '2026.12', '2026.01.05', '2026.12.24.1', '5'])(
    'accepts %s as a version',
    async (version) => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': releaseTasks(version) })
      await createGitHub()
      await setUpAction('release/plan', { token: 'test-token' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(releases()).toStrictEqual([
        { package: 'web', root: 'apps/web', version }
      ])
    }
  )

  it.each([
    { printed: 'v1.2.3', problem: 'must not start with a v' },
    { printed: 'Bumping && echo 1.2.3', problem: 'must be one line' },
    { printed: 'unknown', problem: 'must start with a digit' },
    { printed: '1.2.3.lock', problem: 'must make a valid Git tag' },
    { printed: '1..2', problem: 'must make a valid Git tag' },
    { printed: '1.2~3', problem: 'must make a valid Git tag' },
    { printed: '1.2.', problem: 'must make a valid Git tag' }
  ])(
    'fails when next-version prints "$printed"',
    async ({ printed, problem }) => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': releaseTasks(printed) })
      await createGitHub()
      await setUpAction('release/plan', { token: 'test-token' })

      await run()

      expect(action().failure).toContain('web: next-version printed')
      expect(action().failure).toContain(problem)
    }
  )

  it('names the package and task that failed and sets no output', async () => {
    expect.hasAssertions()

    await createMonorepo({
      'apps/api/mise.toml': releaseTasks('2.0.0'),
      'apps/web/mise.toml':
        '[tasks.next-version]\nrun = "echo no tags >&2; exit 1"\n\n[tasks.prepare-release]\nrun = "true"\n'
    })
    await createGitHub()
    await setUpAction('release/plan', { token: 'test-token' })

    await run()

    expect(action().failure).toContain(
      'web: mise run //apps/web:next-version failed:'
    )
    expect(action().failure).toContain('no tags')
    expect(logged('info')).toContain('api: 2.0.0')
    expect(action().outputs).toStrictEqual({})
  })

  it('runs without the project tools when auto-install is off', async () => {
    expect.hasAssertions()

    // No such version, so installing the project's tools would fail
    await createMonorepo({
      'apps/web/mise.toml': `${releaseTasks('1.2.0')}\n[tools]\njq = "0.0.0"\n`
    })
    await createGitHub()
    await setUpAction('release/plan', { token: 'test-token' })

    await run()

    expect(action().failure).toBeDefined()

    await setUpAction('release/plan', { token: 'test-token' })
    vi.stubEnv('MISE_TASK_RUN_AUTO_INSTALL', 'false')

    await run()

    expect(action().failure).toBeUndefined()
    expect(releases()).toStrictEqual([
      { package: 'web', root: 'apps/web', version: '1.2.0' }
    ])
  })

  it('runs automatic deps providers by default', async () => {
    expect.hasAssertions()

    const repo = await createMonorepo({ 'apps/web/mise.toml': depsProject })
    await createGitHub()
    await setUpAction('release/plan', { token: 'test-token' })

    await run()

    expect(action().failure).toBeUndefined()
    await expect(readdir(path.join(repo.dir, 'apps/web'))).resolves.toContain(
      'generated'
    )
  })

  it.skipIf(!hasDepsAuto)(
    'skips automatic deps providers when MISE_DEPS_AUTO is false',
    async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({ 'apps/web/mise.toml': depsProject })
      await createGitHub()
      await setUpAction('release/plan', { token: 'test-token' })
      vi.stubEnv('MISE_DEPS_AUTO', 'false')

      await run()

      expect(action().failure).toBeUndefined()
      expect(releases()).toStrictEqual([
        { package: 'web', root: 'apps/web', version: '1.2.0' }
      ])
      await expect(
        readdir(path.join(repo.dir, 'apps/web'))
      ).resolves.not.toContain('generated')
    }
  )

  it('leaves out a package whose next-version prints nothing', async () => {
    expect.hasAssertions()

    await createMonorepo({
      'apps/api/mise.toml': releaseTasks(''),
      'apps/web/mise.toml': releaseTasks('1.2.0'),
      'libs/core/mise.toml': ''
    })
    await createGitHub()
    await setUpAction('release/plan', { token: 'test-token' })

    await run()

    expect(action().failure).toBeUndefined()
    expect(releases()).toStrictEqual([
      { package: 'web', root: 'apps/web', version: '1.2.0' }
    ])
    expect(logged('info')).toContain('api: nothing to release')
  })

  it('reads each release page once and refreshes it on a new run', async () => {
    expect.hasAssertions()

    await createMonorepo({
      'apps/api/mise.toml': releaseTasks('1.2.0'),
      'apps/docs/mise.toml': releaseTasks('1.2.0'),
      'apps/web/mise.toml': releaseTasks('1.2.0')
    })
    const github = await createGitHub()
    for (const name of ['api', 'docs', 'web']) {
      github.addPullRequest(
        {
          head: `release/${name}`,
          title: `chore(release): ${name} v1.1.0`
        },
        { merged: true }
      )
    }
    github.addRelease({ draft: false, tagName: 'api-v1.1.0' })
    for (let index = 0; index < 100; index += 1) {
      github.addRelease({ draft: false, tagName: `archive-v1.0.${index}` })
    }
    github.addRelease({ draft: false, tagName: 'web-v1.1.0' })
    await setUpAction('release/plan', { token: 'test-token' })

    await run()

    expect({
      failure: action().failure,
      pages: github.repository.releaseListPages,
      releases: releases()
    }).toStrictEqual({
      failure: undefined,
      pages: [1, 2],
      releases: [
        { package: 'api', root: 'apps/api', version: '1.2.0' },
        { package: 'web', root: 'apps/web', version: '1.2.0' }
      ]
    })

    github.addRelease({ draft: false, tagName: 'docs-v1.1.0' })
    await setUpAction('release/plan', { token: 'test-token' })

    await run()

    expect({
      failure: action().failure,
      pages: github.repository.releaseListPages,
      releases: releases()
    }).toStrictEqual({
      failure: undefined,
      pages: [1, 2, 1, 2],
      releases: ['api', 'docs', 'web'].map((name) => ({
        package: name,
        root: `apps/${name}`,
        version: '1.2.0'
      }))
    })
  })

  describe('with a pending release', () => {
    it('leaves out only packages pending on the default branch', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'apps/api/mise.toml': releaseTasks('2.0.0'),
        'apps/web/mise.toml': releaseTasks('1.3.0')
      })
      const github = await createGitHub()
      github.repository.defaultBranch = 'trunk'
      github.addPullRequest(
        { head: 'release/web', title: 'chore(release): web v1.2.0' },
        { merged: true }
      )
      github.addPullRequest(
        {
          base: 'maintenance',
          head: 'release/api',
          title: 'chore(release): api v1.9.1'
        },
        { merged: true }
      )
      await setUpAction('release/plan', { token: 'test-token' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(releases()).toStrictEqual([
        { package: 'api', root: 'apps/api', version: '2.0.0' }
      ])
      expect(logged('info')).toContain(
        'web: skipped, as web-v1.2.0 from pull request #1 has no published release yet'
      )
    })

    it('leaves out a package until its draft release is published', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': releaseTasks('1.3.0') })
      const github = await createGitHub()
      github.addPullRequest(
        { head: 'release/web', title: 'chore(release): web v1.2.0' },
        { merged: true }
      )
      github.addRelease({ tagName: 'web-v1.2.0' })
      await setUpAction('release/plan', { token: 'test-token' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(releases()).toStrictEqual([])
      expect(logged('info')).toContain(
        'web: skipped, as web-v1.2.0 from pull request #1 has no published release yet'
      )
    })

    it('counts only the latest merged release pull request', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': releaseTasks('1.3.0') })
      const github = await createGitHub()
      github.addPullRequest(
        { head: 'release/web', title: 'chore(release): web v1.1.0' },
        { merged: true }
      )
      github.addPullRequest(
        { head: 'release/web', title: 'chore(release): web v1.2.0' },
        { merged: true }
      )
      github.addPullRequest({
        head: 'release/web',
        state: 'closed',
        title: 'chore(release): web v1.2.1'
      })
      github.addPullRequest({
        head: 'release/web',
        title: 'chore(release): web v1.3.0'
      })
      github.addRelease({ draft: false, tagName: 'web-v1.1.0' })
      github.addRelease({ draft: false, tagName: 'web-v1.2.0' })
      await setUpAction('release/plan', { token: 'test-token' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(releases()).toStrictEqual([
        { package: 'web', root: 'apps/web', version: '1.3.0' }
      ])
    })

    it('fails when the merged title has no version', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': releaseTasks('1.3.0') })
      const github = await createGitHub()
      github.addPullRequest(
        { head: 'release/web', title: 'Release the web app' },
        { merged: true }
      )
      await setUpAction('release/plan', { token: 'test-token' })

      await run()

      expect(action().failure).toBe(
        'web: The release pull request title "Release the web app" doesn\'t read "chore(release): web v<version>"'
      )
    })
  })

  describe('the root package', () => {
    it('is named after the repository, its tags matching v<version>', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/web/mise.toml': recordingTasks('1.2.0'),
        'mise.toml': graphConfig({ 'apps/web': [] }, recordingTasks('3.0.0'))
      })
      await createGitHub({ name: 'shop', owner: 'acme' })
      await setUpAction('release/plan', { token: 'test-token' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(releases()).toStrictEqual([
        { package: 'shop', root: '.', version: '3.0.0' },
        { package: 'web', root: 'apps/web', version: '1.2.0' }
      ])
      await expect(recorded(repo.dir)).resolves.toStrictEqual({
        RELEASE_NAME: 'shop',
        RELEASE_TAG_PATTERN: '^v[0-9]'
      })
      await expect(
        recorded(path.join(repo.dir, 'apps/web'))
      ).resolves.toStrictEqual({
        RELEASE_NAME: 'web',
        RELEASE_TAG_PATTERN: '^web-v[0-9]'
      })
    })

    it('has a pending release under its own title and tag', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'mise.toml': graphConfig({}, releaseTasks('3.0.0'))
      })
      const github = await createGitHub({ name: 'shop' })
      github.addPullRequest(
        { head: 'release/shop', title: 'chore(release): v2.0.0' },
        { merged: true }
      )
      await setUpAction('release/plan', { token: 'test-token' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(releases()).toStrictEqual([])
      expect(logged('info')).toContain(
        'shop: skipped, as v2.0.0 from pull request #1 has no published release yet'
      )
    })
  })

  it('fails when two packages share a name', async () => {
    expect.hasAssertions()

    await createMonorepo({
      'apps/web/mise.toml': releaseTasks('1.0.0'),
      'sites/web/mise.toml': releaseTasks('1.0.0')
    })
    await createGitHub()
    await setUpAction('release/plan', { token: 'test-token' })

    await run()

    expect(action().failure).toBe(
      'Packages apps/web and sites/web are both named web, so they would share tags. Rename one of their folders.'
    )
  })

  it("fails when a package's name reads like a root tag", async () => {
    expect.hasAssertions()

    await createMonorepo({ 'apps/v2/mise.toml': releaseTasks('1.0.0') })
    await createGitHub()
    await setUpAction('release/plan', { token: 'test-token' })

    await run()

    expect(action().failure).toBe(
      "Package apps/v2 is named v2, so its tags, such as v2-v1.0.0, would read as the root package's. Rename its folder so its name doesn't start with v and a digit."
    )
  })

  it.each([
    ['web', 'web-v2'],
    ['web', 'web-v2.1.0'],
    ['a.b+', 'a.b+-v2']
  ])(
    'rejects %s and %s when their tag patterns overlap',
    async (name, other) => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        [`sites/${name}/mise.toml`]: recordingTasks('1.0.0'),
        [`apps/${other}/mise.toml`]: recordingTasks('1.0.0')
      })
      await createGitHub()
      await setUpAction('release/plan', { token: 'test-token' })

      await run()

      expect(action().failure).toBe(
        `Package sites/${name}'s tag pattern matches apps/${other}'s tag ${other}-v1.0.0. Rename one of their folders.`
      )
      await expect(
        readFile(path.join(repo.dir, 'sites', name, 'release.env'))
      ).rejects.toMatchObject({
        code: 'ENOENT'
      })
    }
  )

  it('keeps disjoint patterns for root and named packages', async () => {
    expect.hasAssertions()

    const versions = {
      '.': ['shop', '3.0.0-rc.1+linux', 'v3.0.0-rc.1+linux'],
      'apps/a.b+': ['a.b+', '1.2.0+linux', 'a.b+-v1.2.0+linux'],
      'apps/axb-v2': ['axb-v2', '2.0.0', 'axb-v2-v2.0.0'],
      'apps/web-v2': ['web-v2', '1.2.3-rc.1', 'web-v2-v1.2.3-rc.1'],
      'apps/web-vnext': ['web-vnext', '1.0.0', 'web-vnext-v1.0.0']
    } as const
    const folders = Object.keys(versions).filter((folder) => folder !== '.')
    const repo = await createMonorepo({
      ...Object.fromEntries(
        Object.entries(versions)
          .filter(([folder]) => folder !== '.')
          .map(([folder, [, version]]) => [
            `${folder}/mise.toml`,
            recordingTasks(version)
          ])
      ),
      'mise.toml': graphConfig(
        Object.fromEntries(folders.map((folder) => [folder, []])),
        recordingTasks(versions['.'][1])
      )
    })
    await createGitHub({ name: 'shop' })
    await setUpAction('release/plan', { token: 'test-token' })

    await run()

    expect(action().failure).toBeUndefined()

    const tags = Object.values(versions).map(([, , tag]) => tag)
    for (const [folder, [, , ownTag]] of Object.entries(versions)) {
      const { RELEASE_TAG_PATTERN: pattern } = await recorded(
        path.join(repo.dir, folder)
      )

      expect(
        tags.filter((tag) => new RegExp(pattern ?? '', 'u').test(tag))
      ).toStrictEqual([ownTag])
    }
  })

  describe('release paths', () => {
    it('covers the package and every project it depends on', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/api/mise.toml': '',
        'apps/web/mise.toml': recordingTasks('1.0.0'),
        'libs/core/mise.toml': '',
        'libs/ui/mise.toml': '',
        'mise.toml': graphConfig({
          'apps/api': [],
          'apps/web': ['libs/ui'],
          'libs/core': [],
          'libs/ui': ['libs/core']
        })
      })
      await createGitHub()
      await setUpAction('release/plan', { token: 'test-token' })

      await run()

      expect(action().failure).toBeUndefined()
      await expect(
        readFile(path.join(repo.dir, 'apps/web/paths.txt'), 'utf8')
      ).resolves.toBe('apps/web libs/core libs/ui')
    })

    it('is . for the root package', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'libs/core/mise.toml': '',
        'mise.toml': graphConfig({ 'libs/core': [] }, recordingTasks('1.0.0'))
      })
      await createGitHub()
      await setUpAction('release/plan', { token: 'test-token' })

      await run()

      expect(action().failure).toBeUndefined()
      await expect(
        readFile(path.join(repo.dir, 'paths.txt'), 'utf8')
      ).resolves.toBe('.')
    })

    it.each([
      ['space', 'apps/web libs/core'],
      ['comma', 'apps/web,libs/core'],
      ['newline', 'apps/web\nlibs/core'],
      ['json', '["apps/web","libs/core"]']
    ])('takes the %s paths-format', async (format, expected) => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'apps/web/mise.toml': recordingTasks('1.0.0'),
        'libs/core/mise.toml': '',
        'mise.toml': graphConfig({ 'apps/web': ['libs/core'], 'libs/core': [] })
      })
      await createGitHub()
      await setUpAction('release/plan', {
        'paths-format': format,
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      await expect(
        readFile(path.join(repo.dir, 'apps/web/paths.txt'), 'utf8')
      ).resolves.toBe(expected)
    })

    it('fails on an unknown paths-format', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': releaseTasks('1.0.0') })
      await createGitHub()
      await setUpAction('release/plan', {
        'paths-format': 'tabs',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBe(
        'paths-format is tabs, but must be one of space, comma, newline, json'
      )
    })
  })

  describe('with renamed tasks', () => {
    it('finds packages by next-version-task', async () => {
      expect.hasAssertions()

      await createMonorepo({
        'apps/api/mise.toml': releaseTasks('2.0.0'),
        'apps/web/mise.toml':
          '[tasks.bump]\nrun = "echo 1.2.0"\n\n[tasks.prepare-release]\nrun = "true"\n'
      })
      await createGitHub()
      await setUpAction('release/plan', {
        'next-version-task': 'bump',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(releases()).toStrictEqual([
        { package: 'web', root: 'apps/web', version: '1.2.0' }
      ])
    })

    it('fails when a package lacks prepare-release-task', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': releaseTasks('1.2.0') })
      await createGitHub()
      await setUpAction('release/plan', {
        'prepare-release-task': 'write-release',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBe(
        'Package web (apps/web) defines next-version but not write-release'
      )
    })
  })

  it('fails when GitHub refuses the token', async () => {
    expect.hasAssertions()

    await createMonorepo({ 'apps/web/mise.toml': releaseTasks('1.2.0') })
    await createGitHub()
    await setUpAction('release/plan', { token: 'wrong-token' })

    await run()

    expect(action().failure).toMatch(/Bad credentials/u)
  })
})
