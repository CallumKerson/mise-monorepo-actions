import {
  type Monorepo,
  createMonorepo
} from '../../shared/__fixtures__/monorepo.js'
import { describe, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'

vi.setConfig({ testTimeout: 30_000 })

const exec = promisify(execFile)
const script = path.resolve(import.meta.dirname, '../tasks/release.sh')
const config = ['next-version', 'prepare-release']
  .map((task) =>
    [
      `[tasks.${task}]`,
      `file = ${JSON.stringify(script)}`,
      'tools = { git-cliff = "2.14.2" }',
      `env = { RELEASE_TASK = "${task}" }`,
      ''
    ].join('\n')
  )
  .join('\n')

const runTask =
  (repo: Monorepo, project: string) =>
  async (
    task: string,
    inputs: Record<string, string> = {}
  ): Promise<string> => {
    const name = path.basename(project)
    const { stdout } = await exec('mise', ['run', `//${project}:${task}`], {
      cwd: path.join(repo.dir, project),
      env: {
        ...process.env,
        RELEASE_NAME: name,
        RELEASE_PATHS: project,
        RELEASE_TAG_PATTERN: `^${name}-v[0-9]`,
        ...inputs
      }
    })
    return stdout.trim()
  }

describe('default release tasks', () => {
  it('releases a new package at 0.1.0 and writes its changelog and version file', async () => {
    expect.hasAssertions()

    const repo = await createMonorepo({ 'web/mise.toml': config })
    await repo.commit({ 'web/a.txt': 'feature' }, 'feat: add a page')

    await expect(runTask(repo, 'web')('next-version')).resolves.toBe('0.1.0')

    const notes = await runTask(repo, 'web')('prepare-release', {
      RELEASE_TAG: 'web-v0.1.0',
      RELEASE_VERSION: '0.1.0'
    })

    expect(notes).toBe('### Features\n\n- add a page')
    await expect(
      readFile(path.join(repo.dir, 'web/VERSION'), 'utf8')
    ).resolves.toBe('0.1.0\n')
    await expect(
      readFile(path.join(repo.dir, 'web/CHANGELOG.md'), 'utf8')
    ).resolves.toBe(`# Changelog\n\n## web-v0.1.0\n\n${notes}\n`)
  })

  it('links the changelog to the release and pull requests, and shows useful scopes', async () => {
    expect.hasAssertions()

    const repo = await createMonorepo({ 'web/mise.toml': config })
    await repo.commit({ 'web/a.txt': 'a' }, 'fix(web): repair a link')
    await repo.commit({ 'web/b.txt': 'b' }, 'fix(parser): read tabs (#12)')
    await repo.commit({ 'web/c.txt': 'c' }, 'fix(deps): update a library')
    const url = 'https://github.com/acme/monorepo/releases/tag/web-v0.1.0'

    const notes = await runTask(repo, 'web')('prepare-release', {
      RELEASE_TAG: 'web-v0.1.0',
      RELEASE_URL: url,
      RELEASE_VERSION: '0.1.0'
    })

    expect(notes).toBe(
      [
        '### Fixes',
        '',
        '- repair a link',
        '- **parser:** read tabs (#12)',
        '',
        '### Dependencies',
        '',
        '- update a library'
      ].join('\n')
    )
    await expect(
      readFile(path.join(repo.dir, 'web/CHANGELOG.md'), 'utf8')
    ).resolves.toBe(
      `# Changelog\n\n## [web-v0.1.0](${url})\n\n${notes.replace('(#12)', '([#12](https://github.com/acme/monorepo/pull/12))')}\n`
    )
  })

  it('writes notes with tight lists and one blank line between blocks', async () => {
    expect.hasAssertions()

    const repo = await createMonorepo({ 'web/mise.toml': config })
    await repo.commit({ 'web/a.txt': 'a' }, 'feat: add a page')
    await repo.commit({ 'web/b.txt': 'b' }, 'fix: repair a link')
    await repo.commit({ 'web/c.txt': 'c' }, 'feat: add a form')

    const notes = await runTask(repo, 'web')('prepare-release', {
      RELEASE_TAG: 'web-v0.1.0',
      RELEASE_VERSION: '0.1.0'
    })

    expect(notes).toBe(
      [
        '### Features',
        '',
        '- add a page',
        '- add a form',
        '',
        '### Fixes',
        '',
        '- repair a link'
      ].join('\n')
    )
  })

  it('orders sections by importance and leaves out what does not ship', async () => {
    expect.hasAssertions()

    const repo = await createMonorepo({ 'web/mise.toml': config })
    const messages = [
      'fix(deps): update a runtime dependency',
      'build(deps): update a build tool',
      'chore(deps): update a development dependency',
      'revert: add a form',
      'perf: speed up a page',
      'docs: explain setup',
      'fix: repair a link',
      'feat: add a page',
      'refactor!: drop old settings',
      'feat!: remove old API'
    ]
    for (const [index, message] of messages.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- commits go in order
      await repo.commit({ 'web/a.txt': `${index}` }, message)
    }

    const notes = await runTask(repo, 'web')('prepare-release', {
      RELEASE_TAG: 'web-v0.1.0',
      RELEASE_VERSION: '0.1.0'
    })

    expect(notes).toBe(
      [
        '### Breaking changes',
        '',
        '- drop old settings',
        '- remove old API',
        '',
        '### Features',
        '',
        '- add a page',
        '',
        '### Fixes',
        '',
        '- repair a link',
        '',
        '### Performance',
        '',
        '- speed up a page',
        '',
        '### Reverts',
        '',
        '- add a form',
        '',
        '### Dependencies',
        '',
        '- update a runtime dependency'
      ].join('\n')
    )
  })

  it('skips non-release commits and limits library changes to dependants', async () => {
    expect.hasAssertions()

    const repo = await createMonorepo({
      'api/mise.toml': config,
      'lib/a.txt': '',
      'web/mise.toml': config
    })
    await repo.git('tag', 'web-v0.1.0')
    await repo.git('tag', 'api-v0.1.0')
    await repo.commit({ 'web/README.md': 'Docs' }, 'docs: explain setup')
    const nextWeb = async (): Promise<string> =>
      runTask(repo, 'web')('next-version', { RELEASE_PATHS: '["web","lib"]' })

    await expect(nextWeb()).resolves.toBe('')

    await repo.commit(
      { 'lib/a.txt': 'breaking change' },
      'feat!: remove old API'
    )

    await expect(nextWeb()).resolves.toBe('0.2.0')
    await expect(runTask(repo, 'api')('next-version')).resolves.toBe('')
  })

  it.each([
    { message: 'feat: add a page', next: '0.5.0', version: '0.4.3' },
    { message: 'fix: repair a link', next: '0.4.4', version: '0.4.3' },
    { message: 'feat!: remove old API', next: '0.5.0', version: '0.4.3' },
    { message: 'fix!: drop old links', next: '0.5.0', version: '0.4.3' },
    { message: 'perf: speed up a page', next: '0.4.4', version: '0.4.3' },
    { message: 'revert: add a page', next: '0.4.4', version: '0.4.3' },
    { message: 'fix(deps): update a library', next: '0.4.4', version: '0.4.3' },
    { message: 'build(deps): update a tool', next: '', version: '0.4.3' },
    { message: 'chore(deps): update a tool', next: '', version: '0.4.3' },
    { message: 'feat: add a page', next: '1.3.0', version: '1.2.3' },
    { message: 'fix: repair a link', next: '1.2.4', version: '1.2.3' },
    { message: 'feat!: remove old API', next: '2.0.0', version: '1.2.3' }
  ])(
    'proposes "$next" after $version for "$message"',
    async ({ message, next, version }) => {
      expect.hasAssertions()

      const repo = await createMonorepo({ 'web/mise.toml': config })
      await repo.git('tag', `web-v${version}`)
      await repo.commit({ 'web/a.txt': 'change' }, message)

      await expect(runTask(repo, 'web')('next-version')).resolves.toBe(next)
    }
  )

  it.each([
    {
      file: 'pyproject.toml',
      lock: 'version = 1\n[[package]]\nname = "web"\nversion = "1.0.0"\nsource = { virtual = "web" }\n',
      lockfile: 'uv.lock',
      manifest: '[project]\nname = "web"\nversion = "1.0.0"\n'
    },
    {
      file: 'Cargo.toml',
      lock: 'version = 4\n[[package]]\nname = "web"\nversion = "1.0.0"\n',
      lockfile: 'Cargo.lock',
      manifest: '[package]\nname = "web"\nversion = "1.0.0"\n'
    },
    {
      file: 'package.json',
      lock: '{ "lockfileVersion": 3, "packages": { "web": { "name": "web", "version": "1.0.0" } } }\n',
      lockfile: 'package-lock.json',
      manifest: '{ "name": "web", "version": "1.0.0" }\n'
    }
  ])(
    'updates $file and its workspace entry in $lockfile',
    async ({ file, lock, lockfile, manifest }) => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        [lockfile]: lock,
        [`web/${file}`]: manifest,
        'web/CHANGELOG.md': '# Changelog\n\n## web-v1.0.0\n\nOld notes\n',
        'web/mise.toml': config
      })
      await repo.git('tag', 'web-v1.0.0')
      await repo.commit({ 'web/a.txt': 'fix' }, 'fix: repair a page')
      const notes = await runTask(repo, 'web')('prepare-release', {
        RELEASE_TAG: 'web-v1.0.1',
        RELEASE_VERSION: '1.0.1'
      })

      await expect(
        readFile(path.join(repo.dir, 'web', file), 'utf8')
      ).resolves.toContain('"1.0.1"')
      await expect(
        readFile(path.join(repo.dir, lockfile), 'utf8')
      ).resolves.toContain('"1.0.1"')
      await expect(
        readFile(path.join(repo.dir, 'web/CHANGELOG.md'), 'utf8')
      ).resolves.toBe(
        `# Changelog\n\n## web-v1.0.1\n\n${notes}\n\n## web-v1.0.0\n\nOld notes\n`
      )
    }
  )

  it('changes only the version of the package itself', async () => {
    expect.hasAssertions()

    const manifest = (version: string): string =>
      `[project]\nname = "My_Web"\nversion = "${version}" # released\n\n[tool.other]\nversion = "1.0.0"\n`
    const lock = (version: string): string =>
      `version = 1\n\n[[package]]\nname = "dep"\nversion = "1.0.0"\n\n[[package]]\nname = "my-web"\nversion = "${version}"\nsource = { virtual = "web" }\n`
    const repo = await createMonorepo({
      'uv.lock': lock('1.0.0'),
      'web/mise.toml': config,
      'web/pyproject.toml': manifest('1.0.0')
    })
    await repo.commit({ 'web/a.txt': 'fix' }, 'fix: repair a page')
    await runTask(repo, 'web')('prepare-release', {
      RELEASE_TAG: 'web-v1.0.1',
      RELEASE_VERSION: '1.0.1'
    })

    await expect(
      readFile(path.join(repo.dir, 'web/pyproject.toml'), 'utf8')
    ).resolves.toBe(manifest('1.0.1'))
    await expect(
      readFile(path.join(repo.dir, 'uv.lock'), 'utf8')
    ).resolves.toBe(lock('1.0.1'))
  })

  it.each([
    {
      files: {
        'Cargo.lock': '',
        'web/Cargo.toml':
          '[package]\nname = "web"\nversion.workspace = true\n\n  [package.metadata.deb]\n  version = "7.7.7"\n'
      },
      name: 'a version the manifest inherits',
      reason: 'no static version'
    },
    {
      files: {
        'Cargo.lock':
          '[[package]]\nname = "web"\nversion = "1.0.0"\n\n[[package]]\nname = "web"\nversion = "2.0.0"\n',
        'web/Cargo.toml': '[package]\nname = "web"\nversion = "1.0.0"\n'
      },
      name: 'a lockfile with two packages of that name',
      reason: 'expected one package web'
    },
    {
      files: {
        'Cargo.lock':
          '[[package]]\nname = "web"\nversion = "0.3.0"\nsource = "registry"\n',
        'web/Cargo.toml': '[package]\nname = "web"\nversion = "1.0.0"\n'
      },
      name: "a lockfile with only another project's package of that name",
      reason: 'expected one package web'
    }
  ])('fails on $name', async ({ files, reason }) => {
    expect.hasAssertions()

    const repo = await createMonorepo({ ...files, 'web/mise.toml': config })
    await repo.commit({ 'web/a.txt': 'fix' }, 'fix: repair a page')

    await expect(
      runTask(repo, 'web')('prepare-release', {
        RELEASE_TAG: 'web-v1.0.1',
        RELEASE_VERSION: '1.0.1'
      })
    ).rejects.toThrow(reason)
    // A failure leaves the manifest as it was
    await expect(
      readFile(path.join(repo.dir, 'web/Cargo.toml'), 'utf8')
    ).resolves.toBe(files['web/Cargo.toml'])
  })

  it.each([
    '[bump]\ninitial_tag = "v1.0.0"',
    "[bump]\n  initial_tag = 'v1.0.0'",
    'bump.initial_tag = "v1.0.0"'
  ])(
    'strips the tag prefix from a first version set by %s',
    async (setting) => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'web/custom.toml': `${setting}\n`,
        'web/mise.toml': config
      })
      await repo.commit({ 'web/a.txt': 'a' }, 'feat: add a page')

      await expect(
        runTask(repo, 'web')('next-version', {
          RELEASE_CLIFF_CONFIG: 'custom.toml',
          RELEASE_TAG_PATTERN: '^v[0-9]'
        })
      ).resolves.toBe('1.0.0')
    }
  )

  it.each([
    { input: 'RELEASE_PATHS', value: '' },
    { input: 'RELEASE_EXTRA_PATHS', value: '../docs' },
    { input: 'RELEASE_PATHS', value: '["web"' }
  ])(
    'fails instead of releasing nothing with $input "$value"',
    async ({ input, value }) => {
      expect.hasAssertions()

      const repo = await createMonorepo({ 'web/mise.toml': config })
      await repo.commit({ 'web/a.txt': 'a' }, 'feat: add a page')

      await expect(
        runTask(repo, 'web')('next-version', { [input]: value })
      ).rejects.toThrow('task failed')
    }
  )

  it('accepts extra repository paths and a package-local cliff config', async () => {
    expect.hasAssertions()

    const repo = await createMonorepo({
      'web/custom.toml':
        '[changelog]\nbody = "Custom notes for {{ version }}"\n[bump]\ninitial_tag = "1.0.0"\n',
      'web/mise.toml': config
    })
    await repo.commit({ 'package.json': '{}' }, 'fix: update dependencies')
    const env = {
      RELEASE_CLIFF_CONFIG: 'custom.toml',
      RELEASE_EXTRA_PATHS: '["package.json"]'
    }

    await expect(runTask(repo, 'web')('next-version')).resolves.toBe('')
    await expect(runTask(repo, 'web')('next-version', env)).resolves.toBe(
      '1.0.0'
    )
    await expect(
      runTask(repo, 'web')('prepare-release', {
        ...env,
        RELEASE_TAG: 'web-v1.0.0',
        RELEASE_VERSION: '1.0.0'
      })
    ).resolves.toBe('Custom notes for web-v1.0.0')
    await expect(
      readFile(path.join(repo.dir, 'web/CHANGELOG.md'), 'utf8')
    ).resolves.toBe('# Changelog\n\nCustom notes for web-v1.0.0\n')
  })

  it('lets a cliff config render the changelog and the notes differently', async () => {
    expect.hasAssertions()

    const body = '{{ get_env(name=\\"RELEASE_OUTPUT\\") }} for {{ version }}'
    const repo = await createMonorepo({
      'web/custom.toml': `[changelog]\nbody = "${body}"\n`,
      'web/mise.toml': config
    })
    await repo.commit({ 'web/a.txt': 'a' }, 'feat: add a page')

    await expect(
      runTask(repo, 'web')('prepare-release', {
        RELEASE_CLIFF_CONFIG: 'custom.toml',
        RELEASE_TAG: 'web-v0.1.0',
        RELEASE_VERSION: '0.1.0'
      })
    ).resolves.toBe('notes for web-v0.1.0')
    await expect(
      readFile(path.join(repo.dir, 'web/CHANGELOG.md'), 'utf8')
    ).resolves.toBe('# Changelog\n\nchangelog for web-v0.1.0\n')
  })
})
