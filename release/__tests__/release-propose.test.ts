/**
 * The release/propose action, driven as a workflow drives it: a fixture
 * monorepo and a fake GitHub repository in, then outputs, logs and the
 * repository's pull requests and branches out
 */
import { type FakeGitHub, createGitHub } from '../__fixtures__/github.js'
import {
  type Monorepo,
  createMonorepo
} from '../../shared/__fixtures__/monorepo.js'
import { action, logged, setUpAction } from '../../shared/__fixtures__/core.js'
import { describe, expect, it, vi } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { run } from '../propose/main.js'

vi.mock(
  import('@actions/core'),
  async () => import('../../shared/__fixtures__/core.js')
)

// Each test builds a monorepo and runs real git and mise
vi.setConfig({ testTimeout: 30_000 })

/**
 * A project's mise.toml whose `next-version` prints `version`, and whose
 * `prepare-release` writes `RELEASE_VERSION` to VERSION, deletes OLD.md and
 * prints release notes naming `RELEASE_TAG`
 */
const preparingTasks = (version: string): string =>
  [
    '[tasks.next-version]',
    `run = "echo ${version}"`,
    '',
    '[tasks.prepare-release]',
    "run = '''",
    'printf "%s\\n" "$RELEASE_VERSION" > VERSION',
    'rm -f OLD.md',
    'printf "Notes for %s\\n\\n- Fixed a bug\\n" "$RELEASE_TAG"',
    "'''",
    ''
  ].join('\n')

/** A monorepo with one package, `web`, and the fake GitHub it lives in */
const webMonorepo = async (
  version = '1.2.0'
): Promise<{ github: FakeGitHub; repo: Monorepo }> => {
  const repo = await createMonorepo({
    'apps/web/OLD.md': 'old\n',
    'apps/web/VERSION': '1.1.0\n',
    'apps/web/mise.toml': preparingTasks(version)
  })
  const github = await createGitHub()
  github.repository.refs.set('heads/main', await repo.git('rev-parse', 'HEAD'))
  return { github, repo }
}

describe('release/propose', () => {
  it('refuses to update a release branch shared with a maintenance pull request', async () => {
    expect.hasAssertions()

    const { github } = await webMonorepo()
    const head = 'b'.repeat(40)
    github.repository.refs.set('heads/release/web', head)
    github.addPullRequest({
      base: 'maintenance',
      head: 'release/web',
      title: 'Backport'
    })
    github.addPullRequest({
      head: 'release/web',
      title: 'chore(release): web v1.1.1'
    })
    const before = structuredClone(github.repository.pullRequests)
    await setUpAction('release/propose', {
      package: 'web',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toContain(
      'release/web is the head of pull request #1 into maintenance, expected main'
    )
    expect(github.repository.refs.get('heads/release/web')).toBe(head)
    expect(github.repository.commits.size).toBe(0)
    expect(github.repository.pullRequests).toStrictEqual(before)
  })

  it('proposes a version that is not SemVer', async () => {
    expect.hasAssertions()

    const { github } = await webMonorepo('2026.12')
    await setUpAction('release/propose', {
      package: 'web',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toBeUndefined()
    expect(action().outputs.version).toBe('2026.12')
    expect(github.repository.pullRequests).toMatchObject([
      {
        body: 'Notes for web-v2026.12\n\n- Fixed a bug',
        title: 'chore(release): web v2026.12'
      }
    ])
  })

  it('refuses a bad version before preparing or writing anything', async () => {
    expect.hasAssertions()

    const { github, repo } = await webMonorepo('v1.2.0')
    await setUpAction('release/propose', {
      package: 'web',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toContain(
      'web: next-version printed "v1.2.0", but a version must not start with a v'
    )
    await expect(
      readFile(path.join(repo.dir, 'apps/web/VERSION'), 'utf8')
    ).resolves.toBe('1.1.0\n')
    expect([...github.repository.refs.keys()]).toStrictEqual(['heads/main'])
    expect(github.repository.pullRequests).toStrictEqual([])
  })

  describe('working tree', () => {
    const expectNoRelease = ({ repository }: FakeGitHub): void => {
      expect([...repository.refs.keys()]).toStrictEqual(['heads/main'])
      expect(repository.commits.size).toBe(0)
      expect(repository.pullRequests).toStrictEqual([])
    }

    it.each([
      {
        command: 'ln -s VERSION link',
        diagnostic: 'link: symbolic links',
        kind: 'a symlink'
      },
      {
        command: 'ln -s missing link && git add link',
        diagnostic: 'link: symbolic links',
        kind: 'a dangling symlink'
      },
      {
        command: 'git config core.filemode false && chmod +x VERSION',
        diagnostic: 'VERSION: the file mode',
        kind: 'a mode-only change'
      },
      {
        command: 'touch script && chmod +x script',
        diagnostic: 'script: the file mode',
        kind: 'a new executable'
      }
    ])(
      'refuses $kind before writing a release branch',
      async ({ command, diagnostic }) => {
        expect.hasAssertions()

        const repo = await createMonorepo({
          'apps/web/VERSION': '1.1.0\n',
          'apps/web/mise.toml': [
            '[tasks.next-version]',
            'run = "echo 1.2.0"',
            '[tasks.prepare-release]',
            `run = "${command}"`,
            ''
          ].join('\n')
        })
        const github = await createGitHub()
        github.repository.refs.set(
          'heads/main',
          await repo.git('rev-parse', 'HEAD')
        )
        await setUpAction('release/propose', {
          package: 'web',
          token: 'test-token'
        })

        await run()

        expect(action().failure).toContain(
          `Cannot commit release change to apps/web/${diagnostic}`
        )

        expectNoRelease(github)
      }
    )

    it.each(['staged', 'unstaged', 'untracked'])(
      'preserves %s changes and fails before preparing a release',
      async (kind) => {
        expect.hasAssertions()

        const { github, repo } = await webMonorepo()
        const relative =
          kind === 'untracked' ? 'unrelated.txt' : 'apps/web/VERSION'
        const file = path.join(repo.dir, relative)
        await writeFile(file, 'local work\n')
        if (kind === 'staged') {
          await repo.git('add', '--', relative)
        }
        await repo.git('config', 'status.showUntrackedFiles', 'no')
        const before = await repo.git('status', '--porcelain', '-uall', '-z')
        await setUpAction('release/propose', {
          package: 'web',
          token: 'test-token'
        })

        await run()

        expect(action().failure).toContain('clean checkout')
        await expect(readFile(file, 'utf8')).resolves.toBe('local work\n')
        await expect(
          repo.git('status', '--porcelain', '-uall', '-z')
        ).resolves.toBe(before)

        expectNoRelease(github)
      }
    )

    it.each([
      {
        behaviour: 'preserves a file next-version would overwrite',
        existing: 'local work\n'
      },
      { behaviour: 'refuses a file left by next-version', existing: undefined }
    ])('$behaviour', async ({ existing }) => {
      expect.hasAssertions()

      const { github, repo } = await webMonorepo(
        '1.2.0 && echo note > note.txt'
      )
      const note = path.join(repo.dir, 'apps/web/note.txt')
      if (existing !== undefined) {
        await writeFile(note, existing)
      }
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toContain('next-version')
      await expect(readFile(note, 'utf8')).resolves.toBe(existing ?? 'note\n')
      await expect(repo.git('status', '--porcelain')).resolves.toBe(
        '?? apps/web/note.txt'
      )

      expectNoRelease(github)
    })
  })

  describe('with no open release pull request', () => {
    it('opens against the default branch after a maintenance merge', async () => {
      expect.hasAssertions()

      const { github, repo } = await webMonorepo()
      github.repository.defaultBranch = 'trunk'
      github.repository.refs.set(
        'heads/trunk',
        await repo.git('rev-parse', 'HEAD')
      )
      github.addPullRequest(
        {
          base: 'maintenance',
          head: 'release/web',
          title: 'chore(release): web v1.1.1'
        },
        { merged: true }
      )
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs.operation).toBe('created')
      expect(github.repository.pullRequests[1]?.base).toBe('trunk')
    })

    it('skips opening one when the default branch advances during preparation', async () => {
      expect.hasAssertions()

      const { github } = await webMonorepo()
      github.repository.afterDefaultBranchRead = (): void => {
        github.repository.refs.set('heads/main', 'c'.repeat(40))
      }
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action()).toMatchObject({
        failure: undefined,
        outputs: {
          operation: 'skipped',
          'pull-request-number': '',
          'pull-request-url': '',
          version: '1.2.0'
        }
      })
      expect([...github.repository.refs.keys()]).toStrictEqual(['heads/main'])
      expect(github.repository.pullRequests).toStrictEqual([])
      expect(github.repository.commits.size).toBe(0)
      expect(logged('warning')).toContain(
        'web: skipped, as the default branch changed during preparation'
      )
    })

    it('commits the changed files to release/<name> and opens one', async () => {
      expect.hasAssertions()

      const { github } = await webMonorepo()
      const main = github.repository.refs.get('heads/main')
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs).toStrictEqual({
        operation: 'created',
        'pull-request-number': '1',
        'pull-request-url': 'https://github.com/acme/monorepo/pull/1',
        version: '1.2.0'
      })
      expect(github.repository.pullRequests).toMatchObject([
        {
          base: 'main',
          body: 'Notes for web-v1.2.0\n\n- Fixed a bug',
          head: 'release/web',
          state: 'open',
          title: 'chore(release): web v1.2.0'
        }
      ])

      const head = github.repository.refs.get('heads/release/web') ?? ''

      expect(github.repository.commits.get(head)).toStrictEqual({
        additions: { 'apps/web/VERSION': '1.2.0\n' },
        deletions: ['apps/web/OLD.md'],
        message: 'chore(release): web v1.2.0',
        parent: main,
        signed: true
      })
      expect(logged('info')).toContain('web: opened pull request #1 for 1.2.0')
    })

    it('commits a staged rename and a shared lockfile change alongside ignored build output', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        '.gitignore': 'build.txt\n',
        'apps/web/OLD.md': 'old\n',
        'apps/web/mise.toml': [
          '[tasks.next-version]',
          'run = "echo 1.2.0"',
          '',
          '[tasks.prepare-release]',
          'run = "git mv OLD.md NEW.md && echo updated > ../../shared.lock"',
          ''
        ].join('\n'),
        'shared.lock': 'old\n'
      })
      await writeFile(path.join(repo.dir, 'build.txt'), 'ignored\n')
      const github = await createGitHub()
      github.repository.refs.set(
        'heads/main',
        await repo.git('rev-parse', 'HEAD')
      )
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      const head = github.repository.refs.get('heads/release/web') ?? ''

      expect(action().failure).toBeUndefined()
      expect(github.repository.commits.get(head)?.additions).toStrictEqual({
        'apps/web/NEW.md': 'old\n',
        'shared.lock': 'updated\n'
      })
      expect(github.repository.commits.get(head)?.deletions).toStrictEqual([
        'apps/web/OLD.md'
      ])
    })

    it('resets a release branch left from an earlier release', async () => {
      expect.hasAssertions()

      const { github } = await webMonorepo()
      const main = github.repository.refs.get('heads/main')
      github.repository.refs.set('heads/release/web', 'b'.repeat(40))
      github.addPullRequest(
        { head: 'release/web', title: 'chore(release): web v1.1.0' },
        { merged: true }
      )
      github.addRelease({ draft: false, tagName: 'web-v1.1.0' })
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs.operation).toBe('created')

      const head = github.repository.refs.get('heads/release/web') ?? ''

      expect(github.repository.commits.get(head)?.parent).toBe(main)
    })

    it('skips it, with a warning, when GitHub refuses to reset a release branch left from an earlier release', async () => {
      expect.hasAssertions()

      const { github } = await webMonorepo()
      github.repository.refs.set('heads/release/web', 'b'.repeat(40))
      github.repository.protectedBranches.add('release/web')
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs).toStrictEqual({
        operation: 'skipped',
        'pull-request-number': '',
        'pull-request-url': '',
        version: '1.2.0'
      })
      expect(github.repository.refs.get('heads/release/web')).toBe(
        'b'.repeat(40)
      )
      expect(github.repository.pullRequests).toStrictEqual([])
      expect(logged('warning')).toContain(
        'web: skipped, as GitHub refused to reset release/web: Cannot update this protected ref.; the next push retries it'
      )
    })

    it('titles a root package chore(release): v<version>', async () => {
      expect.hasAssertions()

      const repo = await createMonorepo({
        'mise.toml': `monorepo_root = true\n\n[settings]\nexperimental = true\n\n[monorepo]\nconfig_roots = []\n\n[monorepo.projects."custom:root"]\nroot = "."\n\n${preparingTasks('3.0.0')}`
      })
      const github = await createGitHub({ name: 'shop' })
      github.repository.refs.set(
        'heads/main',
        await repo.git('rev-parse', 'HEAD')
      )
      await setUpAction('release/propose', {
        package: 'shop',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(github.repository.pullRequests).toMatchObject([
        {
          body: 'Notes for v3.0.0\n\n- Fixed a bug',
          head: 'release/shop',
          title: 'chore(release): v3.0.0'
        }
      ])
    })
  })

  describe('auto-merge', () => {
    const inputs = { package: 'web', token: 'test-token' }

    it.each(['merge', 'rebase', 'squash'])(
      'turns it on with the %s method when it opens the pull request',
      async (method) => {
        expect.hasAssertions()

        const { github } = await webMonorepo()
        await setUpAction('release/propose', {
          ...inputs,
          'auto-merge': method
        })

        await run()

        expect(action().failure).toBeUndefined()
        expect(action().outputs.operation).toBe('created')
        expect(github.repository.pullRequests).toMatchObject([
          { autoMerge: method.toUpperCase() }
        ])
      }
    )

    it.each([
      { expected: 'MERGE', repository: {}, when: 'everything is allowed' },
      {
        expected: 'SQUASH',
        repository: { mergeMethods: new Set(['rebase', 'squash'] as const) },
        when: 'the repository refuses merge commits'
      },
      {
        expected: 'REBASE',
        repository: { mergeMethods: new Set(['rebase'] as const) },
        when: 'the repository only allows rebasing'
      },
      {
        expected: 'REBASE',
        repository: { rulesetMergeMethods: ['rebase' as const] },
        when: 'a ruleset only allows rebasing'
      },
      {
        expected: 'SQUASH',
        repository: { requiresLinearHistory: true },
        when: 'a ruleset requires a linear history'
      },
      {
        expected: 'SQUASH',
        repository: {
          mergeMethods: new Set(['squash'] as const),
          requiresUpToDate: null
        },
        when: 'the plan has no rulesets'
      }
    ])(
      'uses $expected for auto when $when',
      async ({ expected, repository }) => {
        expect.hasAssertions()

        const { github } = await webMonorepo()
        Object.assign(github.repository, repository)
        await setUpAction('release/propose', {
          ...inputs,
          'auto-merge': 'auto'
        })

        await run()

        expect(action().failure).toBeUndefined()
        expect(logged('warning')).toStrictEqual([])
        expect(github.repository.pullRequests).toMatchObject([
          { autoMerge: expected }
        ])
      }
    )

    it.each(['auto', 'merge'])(
      "leaves the method to the base branch's merge queue for %s, even when the repository doesn't allow auto-merge",
      async (method) => {
        expect.hasAssertions()

        const { github } = await webMonorepo()
        github.repository.allowsAutoMerge = false
        github.repository.mergeQueueMethod = 'REBASE'
        await setUpAction('release/propose', {
          ...inputs,
          'auto-merge': method
        })

        await run()

        expect(action().failure).toBeUndefined()
        expect(logged('warning')).toStrictEqual([])
        expect(logged('info')).toContain(
          'web: pull request #1 joins the merge queue once it is ready'
        )
        expect(github.repository.pullRequests).toMatchObject([
          { autoMerge: 'REBASE' }
        ])
      }
    )

    it('leaves the pull request open, with a warning, when auto finds no allowed method', async () => {
      expect.hasAssertions()

      const { github } = await webMonorepo()
      github.repository.mergeMethods = new Set(['merge'])
      github.repository.rulesetMergeMethods = ['squash']
      await setUpAction('release/propose', { ...inputs, 'auto-merge': 'auto' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(github.repository.pullRequests).toMatchObject([
        { autoMerge: null, state: 'open' }
      ])
      expect(logged('warning').join('\n')).toContain(
        "the repository's settings and main's rulesets allow no merge method in common"
      )
    })

    it('stays off unless asked for', async () => {
      expect.hasAssertions()

      const { github } = await webMonorepo()
      await setUpAction('release/propose', inputs)

      await run()

      expect(action().outputs.operation).toBe('created')
      expect(github.repository.pullRequests).toMatchObject([
        { autoMerge: null }
      ])
    })

    it('stays off on a later update when someone turned it off to hold the release', async () => {
      expect.hasAssertions()

      const { github, repo } = await webMonorepo()
      const withAutoMerge = { ...inputs, 'auto-merge': 'squash' }
      await setUpAction('release/propose', withAutoMerge)
      await run()
      await repo.git('reset', '--hard', '--quiet')
      const [opened] = github.repository.pullRequests
      if (opened) {
        opened.autoMerge = null
      }
      github.repository.refs.set(
        'heads/main',
        await repo.commit({ 'apps/web/mise.toml': preparingTasks('1.3.0') })
      )
      await setUpAction('release/propose', withAutoMerge)

      await run()

      expect(action().outputs.operation).toBe('updated')
      expect(github.repository.pullRequests).toMatchObject([
        { autoMerge: null, title: 'chore(release): web v1.3.0' }
      ])
    })

    it('leaves the pull request open, with a warning, when GitHub refuses', async () => {
      expect.hasAssertions()

      const { github } = await webMonorepo()
      github.repository.allowsAutoMerge = false
      await setUpAction('release/propose', {
        ...inputs,
        'auto-merge': 'squash'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs).toMatchObject({
        operation: 'created',
        'pull-request-number': '1'
      })
      expect(github.repository.pullRequests).toMatchObject([
        { autoMerge: null, state: 'open' }
      ])
      expect(logged('warning').join('\n')).toContain(
        'web: could not turn on auto-merge for pull request #1'
      )
      expect(logged('warning').join('\n')).toContain(
        'Auto merge is not allowed for this repository'
      )
    })

    it('refuses an unknown method before writing anything', async () => {
      expect.hasAssertions()

      const { github } = await webMonorepo()
      await setUpAction('release/propose', { ...inputs, 'auto-merge': 'true' })

      await run()

      expect(action().failure).toContain(
        'auto-merge is true, but must be empty or one of auto, merge, squash, rebase'
      )
      expect([...github.repository.refs.keys()]).toStrictEqual(['heads/main'])
      expect(github.repository.pullRequests).toStrictEqual([])
    })
  })

  describe('with an open release pull request', () => {
    it.each([
      'push',
      'default branch switch',
      'default branch switch with retarget'
    ])(
      'leaves the branch and pull request untouched after a %s during preparation',
      async (change) => {
        expect.hasAssertions()

        const { github, repo } = await webMonorepo()
        const head = 'b'.repeat(40)
        github.repository.refs.set('heads/release/web', head)
        const open = github.addPullRequest({
          body: 'Original notes',
          head: 'release/web',
          title: 'chore(release): web v1.1.1'
        })
        const checkout = await repo.git('rev-parse', 'HEAD')
        github.repository.afterDefaultBranchRead = (): void => {
          if (change === 'push') {
            github.repository.refs.set('heads/main', 'c'.repeat(40))
          } else {
            github.repository.defaultBranch = 'trunk'
            github.repository.refs.set('heads/trunk', checkout)
            if (change === 'default branch switch with retarget') {
              open.base = 'trunk'
            }
          }
        }
        await setUpAction('release/propose', {
          package: 'web',
          token: 'test-token'
        })

        await run()

        expect(action()).toMatchObject({
          failure: undefined,
          outputs: {
            operation: 'skipped',
            'pull-request-number': '1',
            'pull-request-url': 'https://github.com/acme/monorepo/pull/1',
            version: '1.2.0'
          }
        })
        expect(github.repository.refs.get('heads/release/web')).toBe(head)
        expect(github.repository.commits.size).toBe(0)
        expect(github.repository.pullRequests).toMatchObject([
          {
            body: 'Original notes',
            title: 'chore(release): web v1.1.1'
          }
        ])
        expect(logged('warning')).toContain(
          'web: skipped, as the default branch changed during preparation'
        )
      }
    )

    it('moves release/<name> to a new release commit and keeps it open when the version changes', async () => {
      expect.hasAssertions()

      const { github, repo } = await webMonorepo()
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })
      await run()
      await repo.git('reset', '--hard', '--quiet')
      const main = await repo.commit({
        'apps/web/mise.toml': preparingTasks('1.3.0')
      })
      github.repository.refs.set('heads/main', main)
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs).toStrictEqual({
        operation: 'updated',
        'pull-request-number': '1',
        'pull-request-url': 'https://github.com/acme/monorepo/pull/1',
        version: '1.3.0'
      })
      expect(github.repository.pullRequests).toMatchObject([
        {
          body: 'Notes for web-v1.3.0\n\n- Fixed a bug',
          head: 'release/web',
          state: 'open',
          title: 'chore(release): web v1.3.0'
        }
      ])

      const head = github.repository.refs.get('heads/release/web') ?? ''

      expect(github.repository.commits.get(head)).toStrictEqual({
        additions: { 'apps/web/VERSION': '1.3.0\n' },
        deletions: ['apps/web/OLD.md'],
        message: 'chore(release): web v1.3.0',
        parent: main,
        signed: true
      })
      expect(logged('info')).toContain('web: updated pull request #1 for 1.3.0')
    })

    it("updates it when prepare-release's output changes but the version doesn't", async () => {
      expect.hasAssertions()

      const { github, repo } = await webMonorepo()
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })
      await run()
      await repo.git('reset', '--hard', '--quiet')
      github.repository.refs.set(
        'heads/main',
        await repo.commit({
          'apps/web/mise.toml': preparingTasks('1.2.0')
            .replace('Fixed a bug', 'Fixed two bugs')
            .replace('rm -f OLD.md', 'printf "new\\n" > NEW.md')
        })
      )
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs.operation).toBe('updated')
      expect(github.repository.pullRequests).toMatchObject([
        {
          body: 'Notes for web-v1.2.0\n\n- Fixed two bugs',
          title: 'chore(release): web v1.2.0'
        }
      ])

      const head = github.repository.refs.get('heads/release/web') ?? ''

      expect(github.repository.commits.get(head)).toMatchObject({
        additions: {
          'apps/web/NEW.md': 'new\n',
          'apps/web/VERSION': '1.2.0\n'
        },
        deletions: []
      })
    })

    it('moves an unchanged release onto the default branch when a ruleset requires it to be up to date', async () => {
      expect.hasAssertions()

      const { github, repo } = await webMonorepo()
      github.repository.requiresUpToDate = true
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })
      await run()
      await repo.git('reset', '--hard', '--quiet')
      const main = await repo.commit({ 'README.md': 'Unrelated\n' })
      github.repository.refs.set('heads/main', main)
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs).toStrictEqual({
        operation: 'updated',
        'pull-request-number': '1',
        'pull-request-url': 'https://github.com/acme/monorepo/pull/1',
        version: '1.2.0'
      })

      const head = github.repository.refs.get('heads/release/web') ?? ''

      expect(github.repository.commits.get(head)).toMatchObject({
        additions: { 'apps/web/VERSION': '1.2.0\n' },
        parent: main
      })
    })

    it('leaves it alone, with a warning, while it is in a merge queue', async () => {
      expect.hasAssertions()

      const { github, repo } = await webMonorepo()
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })
      await run()
      const head = github.repository.refs.get('heads/release/web')
      github.repository.pullRequests = github.repository.pullRequests.map(
        (pullRequest) => ({
          ...pullRequest,
          inMergeQueue: true
        })
      )
      await repo.git('reset', '--hard', '--quiet')
      github.repository.refs.set(
        'heads/main',
        await repo.commit({ 'apps/web/mise.toml': preparingTasks('1.3.0') })
      )
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs).toStrictEqual({
        operation: 'skipped',
        'pull-request-number': '1',
        'pull-request-url': 'https://github.com/acme/monorepo/pull/1',
        version: '1.3.0'
      })
      expect(github.repository.refs.get('heads/release/web')).toBe(head)
      expect(github.repository.pullRequests[0]?.title).toBe(
        'chore(release): web v1.2.0'
      )
      expect(logged('warning')).toContain(
        'web: skipped, as pull request #1 is in a merge queue'
      )
    })

    it('skips it, with a warning, when GitHub refuses the reset', async () => {
      expect.hasAssertions()

      const { github, repo } = await webMonorepo()
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })
      await run()
      const head = github.repository.refs.get('heads/release/web')
      github.repository.protectedBranches.add('release/web')
      await repo.git('reset', '--hard', '--quiet')
      github.repository.refs.set(
        'heads/main',
        await repo.commit({ 'apps/web/mise.toml': preparingTasks('1.3.0') })
      )
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs).toStrictEqual({
        operation: 'skipped',
        'pull-request-number': '1',
        'pull-request-url': 'https://github.com/acme/monorepo/pull/1',
        version: '1.3.0'
      })
      expect(github.repository.refs.get('heads/release/web')).toBe(head)
      expect(github.repository.pullRequests[0]?.title).toBe(
        'chore(release): web v1.2.0'
      )
      expect(logged('warning')).toContain(
        'web: skipped, as GitHub refused to reset release/web: Cannot update this protected ref.; the next push retries it'
      )
    })

    it.each(
      (
        [
          [401, 'Bad credentials', {}, 'release token is valid'],
          [429, 'Too many requests', {}, 'API rate limit resets'],
          [403, 'Forbidden', { 'retry-after': '60' }, 'API rate limit resets'],
          [
            403,
            'Forbidden',
            { 'x-ratelimit-remaining': '0' },
            'API rate limit resets'
          ],
          [403, 'Secondary rate limit', {}, 'API rate limit resets'],
          [422, 'Reference does not exist', {}, 'Reference does not exist'],
          [503, 'Service unavailable', {}, 'Service unavailable']
        ] as const
      ).map(([status, message, headers, diagnostic]) => ({
        diagnostic,
        headers,
        message,
        status
      }))
    )(
      'fails without mutating state when the reset returns $status $message',
      async ({ status, message, headers, diagnostic }) => {
        expect.hasAssertions()

        const { github } = await webMonorepo()
        const head = 'b'.repeat(40)
        github.repository.refs.set('heads/release/web', head)
        github.addPullRequest({
          head: 'release/web',
          title: 'chore(release): web v1.1.1'
        })
        github.repository.refUpdateFailure = { headers, message, status }
        const before = structuredClone(github.repository.pullRequests)
        await setUpAction('release/propose', {
          package: 'web',
          token: 'test-token'
        })

        await run()

        expect(action().failure).toContain(
          `GitHub could not reset release/web (HTTP ${status})`
        )
        expect(action().failure).toContain(diagnostic)
        expect({
          operation: action().outputs.operation,
          warnings: logged('warning')
        }).toStrictEqual({
          operation: undefined,
          warnings: []
        })
        // A commit no branch points at changes nothing anyone sees
        expect({
          head: github.repository.refs.get('heads/release/web'),
          pullRequests: github.repository.pullRequests
        }).toStrictEqual({ head, pullRequests: before })
      }
    )

    it('skips it, warning that the token may lack contents write permission, when GitHub forbids the reset', async () => {
      expect.hasAssertions()

      const { github, repo } = await webMonorepo()
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })
      await run()
      github.repository.readOnly = true
      await repo.git('reset', '--hard', '--quiet')
      github.repository.refs.set(
        'heads/main',
        await repo.commit({ 'apps/web/mise.toml': preparingTasks('1.3.0') })
      )
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs.operation).toBe('skipped')
      expect(logged('warning')).toContain(
        'web: skipped, as GitHub refused to reset release/web: Resource not accessible by integration (the token may lack contents write permission); the next push retries it'
      )
    })
  })

  describe('does nothing', () => {
    it('when next-version prints no version', async () => {
      expect.hasAssertions()

      const { github } = await webMonorepo('')
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs).toStrictEqual({
        operation: 'unchanged',
        'pull-request-number': '',
        'pull-request-url': '',
        version: ''
      })
      expect(github.repository.pullRequests).toStrictEqual([])
      expect([...github.repository.refs.keys()]).toStrictEqual(['heads/main'])
      expect(logged('info')).toContain('web: nothing to release')
    })

    it.each([
      { draft: false, name: 'no release' },
      { draft: true, name: 'a draft release' }
    ])(
      'when the package has a pending release with $name',
      async ({ draft }) => {
        expect.hasAssertions()

        const { github, repo } = await webMonorepo()
        github.addPullRequest(
          { head: 'release/web', title: 'chore(release): web v1.1.0' },
          { merged: true }
        )
        if (draft) {
          github.addRelease({ tagName: 'web-v1.1.0' })
        }
        await setUpAction('release/propose', {
          package: 'web',
          token: 'test-token'
        })

        await run()

        expect(action().failure).toBeUndefined()
        expect(action().outputs).toMatchObject({
          operation: 'unchanged',
          version: ''
        })
        expect(github.repository.commits.size).toBe(0)
        await expect(repo.git('status', '--porcelain')).resolves.toBe('')
        expect(logged('info')).toContain(
          'web: skipped, as web-v1.1.0 from pull request #1 has no published release yet'
        )
      }
    )

    it("when the checkout is behind the default branch's head", async () => {
      expect.hasAssertions()

      const { github } = await webMonorepo()
      github.repository.refs.set('heads/main', 'c'.repeat(40))
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs).toStrictEqual({
        operation: 'skipped',
        'pull-request-number': '',
        'pull-request-url': '',
        version: '1.2.0'
      })
      expect([...github.repository.refs.keys()]).toStrictEqual(['heads/main'])
      expect(logged('warning')).toContain(
        `web: skipped, as the checkout isn't main's head, ${'c'.repeat(40)}; the run for that push proposes the release`
      )
    })

    it('when the open pull request already holds the release', async () => {
      expect.hasAssertions()

      const { github, repo } = await webMonorepo()
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })
      await run()
      const head = github.repository.refs.get('heads/release/web')
      await repo.git('reset', '--hard', '--quiet')
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs).toStrictEqual({
        operation: 'unchanged',
        'pull-request-number': '1',
        'pull-request-url': 'https://github.com/acme/monorepo/pull/1',
        version: '1.2.0'
      })
      expect(github.repository.refs.get('heads/release/web')).toBe(head)
      expect(github.repository.commits.size).toBe(1)
      expect(logged('info')).toContain(
        'web: pull request #1 already holds 1.2.0'
      )
    })

    it('when the open pull request already holds the release on the head a ruleset requires', async () => {
      expect.hasAssertions()

      const { github, repo } = await webMonorepo()
      github.repository.requiresUpToDate = true
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })
      await run()
      await repo.git('reset', '--hard', '--quiet')
      await setUpAction('release/propose', {
        package: 'web',
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(action().outputs.operation).toBe('unchanged')
    })

    it.each([
      { requiresUpToDate: false, title: 'no ruleset requires otherwise' },
      { requiresUpToDate: null, title: 'the plan has no rulesets' }
    ])(
      'when the open pull request holds the release but is behind, and $title',
      async ({ requiresUpToDate }) => {
        expect.hasAssertions()

        const { github, repo } = await webMonorepo()
        github.repository.requiresUpToDate = requiresUpToDate
        await setUpAction('release/propose', {
          package: 'web',
          token: 'test-token'
        })
        await run()
        const head = github.repository.refs.get('heads/release/web')
        await repo.git('reset', '--hard', '--quiet')
        github.repository.refs.set(
          'heads/main',
          await repo.commit({ 'README.md': 'Unrelated\n' })
        )
        await setUpAction('release/propose', {
          package: 'web',
          token: 'test-token'
        })

        await run()

        expect(action().failure).toBeUndefined()
        expect(action().outputs.operation).toBe('unchanged')
        expect(github.repository.refs.get('heads/release/web')).toBe(head)
      }
    )
  })

  it('updates a pull request whose changes outgrow the compare API, as it may not hold the release', async () => {
    expect.hasAssertions()

    /*
     * The first run writes 301 files; once `smaller` exists, a run writes
     * only the first 300, which is all the compare API lists of the first
     */
    const repo = await createMonorepo({
      'apps/web/.gitignore': 'smaller\n',
      'apps/web/mise.toml': [
        '[tasks.next-version]',
        'run = "echo 1.2.0"',
        '',
        '[tasks.prepare-release]',
        "run = '''",
        'last=301',
        'if [ -f smaller ]; then last=300; fi',
        'for each in $(seq -w 1 "$last"); do echo "$each" > "file$each.txt"; done',
        'echo Notes',
        "'''",
        ''
      ].join('\n')
    })
    const github = await createGitHub()
    github.repository.refs.set(
      'heads/main',
      await repo.git('rev-parse', 'HEAD')
    )
    await setUpAction('release/propose', {
      package: 'web',
      token: 'test-token'
    })
    await run()
    await repo.git('clean', '-fdq')
    await writeFile(path.join(repo.dir, 'apps/web/smaller'), '')
    await setUpAction('release/propose', {
      package: 'web',
      token: 'test-token'
    })

    await run()

    expect(logged('info')).not.toContain(
      'web: pull request #1 already holds 1.2.0'
    )
    expect(action().failure).toBeUndefined()
    expect(action().outputs.operation).toBe('updated')

    const head = github.repository.refs.get('heads/release/web') ?? ''

    expect(
      Object.keys(github.repository.commits.get(head)?.additions ?? {})
    ).toHaveLength(300)
  })

  it('fails when there is no such package', async () => {
    expect.hasAssertions()

    await webMonorepo()
    await setUpAction('release/propose', {
      package: 'api',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toBe(
      'There is no package named api; the packages are web'
    )
  })
})
