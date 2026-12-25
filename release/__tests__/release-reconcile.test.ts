/**
 * The release/reconcile action, driven as a workflow drives it: a fixture
 * monorepo and a fake GitHub repository in, then outputs and the repository's
 * tags and releases out
 */
import { type FakeGitHub, createGitHub } from '../__fixtures__/github.js'
import { action, setUpAction } from '../../shared/__fixtures__/core.js'
import { describe, expect, it, vi } from 'vitest'
import { createMonorepo } from '../../shared/__fixtures__/monorepo.js'
import { run } from '../reconcile/main.js'

vi.mock(
  import('@actions/core'),
  async () => import('../../shared/__fixtures__/core.js')
)

// Each test builds a monorepo and runs real git and mise
vi.setConfig({ testTimeout: 30_000 })

/** A package's mise.toml with both release tasks, neither of which runs */
const releaseTasks =
  '[tasks.next-version]\nrun = "false"\n\n[tasks.prepare-release]\nrun = "false"\n'

const releases = (): unknown => JSON.parse(action().outputs.releases ?? 'null')

/** A made-up commit SHA, `character` 40 times */
const sha = (character: string): string => character.repeat(40)

describe('release/reconcile', () => {
  it('needs no GitHub access when there are no packages', async () => {
    expect.hasAssertions()

    await createMonorepo({ 'docs/mise.toml': '' })
    await createGitHub()
    await setUpAction('release/reconcile', { token: 'unused-token' })

    await run()

    expect(action().failure).toBeUndefined()
    expect(releases()).toStrictEqual([])
  })

  it('ignores a release pull request merged into a maintenance branch', async () => {
    expect.hasAssertions()

    await createMonorepo({ 'apps/web/mise.toml': releaseTasks })
    const github = await createGitHub()
    github.addPullRequest(
      {
        base: 'maintenance',
        head: 'release/web',
        title: 'chore(release): web v1.1.1'
      },
      { merged: true }
    )
    await setUpAction('release/reconcile', { token: 'test-token' })

    await run()

    expect(action().failure).toBeUndefined()
    expect(releases()).toStrictEqual([])
    expect([...github.repository.refs.keys()]).toStrictEqual(['heads/main'])
    expect(github.repository.releases).toStrictEqual([])
  })

  it('tags a merged release pull request and drafts its release', async () => {
    expect.hasAssertions()

    await createMonorepo({ 'apps/web/mise.toml': releaseTasks })
    const github = await createGitHub()
    github.addPullRequest(
      {
        body: '- Fixed a bug',
        head: 'release/web',
        mergeCommitSha: sha('b'),
        title: 'chore(release): web v1.2.0'
      },
      { merged: true }
    )
    await setUpAction('release/reconcile', { token: 'test-token' })

    await run()

    expect(action().failure).toBeUndefined()
    expect(github.repository.refs.get('tags/web-v1.2.0')).toBe(sha('b'))
    expect(github.repository.releases).toMatchObject([
      {
        body: '- Fixed a bug',
        draft: true,
        name: 'web v1.2.0',
        tagName: 'web-v1.2.0'
      }
    ])
    expect(releases()).toStrictEqual([
      {
        package: 'web',
        root: 'apps/web',
        sha: sha('b'),
        tag: 'web-v1.2.0',
        url: 'https://github.com/acme/monorepo/releases/tag/web-v1.2.0',
        version: '1.2.0'
      }
    ])
  })

  it.each(['1.2.3-rc.1+build.5', '2026.12', '2026.01.05', '2026.12.24.1', '5'])(
    'drafts a release of %s',
    async (version) => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': releaseTasks })
      const github = await createGitHub()
      github.addPullRequest(
        {
          head: 'release/web',
          mergeCommitSha: sha('b'),
          title: `chore(release): web v${version}`
        },
        { merged: true }
      )
      await setUpAction('release/reconcile', { token: 'test-token' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(github.repository.refs.get(`tags/web-v${version}`)).toBe(sha('b'))
      expect(releases()).toMatchObject([{ tag: `web-v${version}`, version }])
    }
  )

  it.each(['2026.12', '5'])(
    'drafts a root package release of %s',
    async (version) => {
      expect.hasAssertions()

      await createMonorepo({
        'mise.toml': `monorepo_root = true\n\n[monorepo]\nconfig_roots = []\n\n[monorepo.projects."custom:root"]\nroot = "."\n\n[settings]\nexperimental = true\n\n${releaseTasks}`
      })
      const github = await createGitHub()
      github.addPullRequest(
        {
          head: 'release/monorepo',
          mergeCommitSha: sha('b'),
          title: `chore(release): v${version}`
        },
        { merged: true }
      )
      await setUpAction('release/reconcile', { token: 'test-token' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(github.repository.refs.get(`tags/v${version}`)).toBe(sha('b'))
      expect(releases()).toMatchObject([{ tag: `v${version}`, version }])
    }
  )

  it('keeps a draft that already exists and still lists it', async () => {
    expect.hasAssertions()

    await createMonorepo({ 'apps/web/mise.toml': releaseTasks })
    const github = await createGitHub()
    github.addPullRequest(
      {
        head: 'release/web',
        mergeCommitSha: sha('b'),
        title: 'chore(release): web v1.2.0'
      },
      { merged: true }
    )
    github.repository.refs.set('tags/web-v1.2.0', sha('b'))
    github.addRelease({ name: 'web v1.2.0', tagName: 'web-v1.2.0' })
    await setUpAction('release/reconcile', { token: 'test-token' })

    await run()

    expect(action().failure).toBeUndefined()
    expect(github.repository.releases).toHaveLength(1)
    expect(releases()).toStrictEqual([
      {
        package: 'web',
        root: 'apps/web',
        sha: sha('b'),
        tag: 'web-v1.2.0',
        url: 'https://github.com/acme/monorepo/releases/tag/web-v1.2.0',
        version: '1.2.0'
      }
    ])
  })

  describe('when a draft already exists', () => {
    it('recreates a missing tag at the merge commit', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': releaseTasks })
      const github = await createGitHub()
      github.addPullRequest(
        {
          head: 'release/web',
          mergeCommitSha: sha('b'),
          title: 'chore(release): web v1.2.0'
        },
        { merged: true }
      )
      github.addRelease({ name: 'web v1.2.0', tagName: 'web-v1.2.0' })
      await setUpAction('release/reconcile', { token: 'test-token' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(github.repository.refs.get('tags/web-v1.2.0')).toBe(sha('b'))
      expect(github.repository.releases).toHaveLength(1)
    })

    it('fails when the tag is at another commit', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': releaseTasks })
      const github = await createGitHub()
      github.addPullRequest(
        {
          head: 'release/web',
          mergeCommitSha: sha('b'),
          title: 'chore(release): web v1.2.0'
        },
        { merged: true }
      )
      github.repository.refs.set('tags/web-v1.2.0', sha('c'))
      github.addRelease({ name: 'web v1.2.0', tagName: 'web-v1.2.0' })
      await setUpAction('release/reconcile', { token: 'test-token' })

      await run()

      expect(action().failure).toBe(
        `web: Tag web-v1.2.0 is at ${sha('c')}, not at ${sha('b')}, the merge commit of release pull request #1. Delete the tag or point it at the merge commit.`
      )
    })
  })

  describe('when the tag exists', () => {
    it('reuses a tag at the merge commit', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': releaseTasks })
      const github = await createGitHub()
      github.addPullRequest(
        {
          head: 'release/web',
          mergeCommitSha: sha('b'),
          title: 'chore(release): web v1.2.0'
        },
        { merged: true }
      )
      github.repository.refs.set('tags/web-v1.2.0', sha('b'))
      await setUpAction('release/reconcile', { token: 'test-token' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(github.repository.releases).toMatchObject([
        { draft: true, tagName: 'web-v1.2.0' }
      ])
    })

    it('fails when the tag is at another commit', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': releaseTasks })
      const github = await createGitHub()
      github.addPullRequest(
        {
          head: 'release/web',
          mergeCommitSha: sha('b'),
          title: 'chore(release): web v1.2.0'
        },
        { merged: true }
      )
      github.repository.refs.set('tags/web-v1.2.0', sha('c'))
      await setUpAction('release/reconcile', { token: 'test-token' })

      await run()

      expect(action().failure).toBe(
        `web: Tag web-v1.2.0 is at ${sha('c')}, not at ${sha('b')}, the merge commit of release pull request #1. Delete the tag or point it at the merge commit.`
      )
      expect(github.repository.releases).toStrictEqual([])
    })

    it('reuses an annotated tag of the merge commit', async () => {
      expect.hasAssertions()

      await createMonorepo({ 'apps/web/mise.toml': releaseTasks })
      const github = await createGitHub()
      github.addPullRequest(
        {
          head: 'release/web',
          mergeCommitSha: sha('b'),
          title: 'chore(release): web v1.2.0'
        },
        { merged: true }
      )
      github.repository.refs.set('tags/web-v1.2.0', sha('d'))
      github.repository.tagObjects.set(sha('d'), sha('b'))
      await setUpAction('release/reconcile', { token: 'test-token' })

      await run()

      expect(action().failure).toBeUndefined()
      expect(github.repository.releases).toMatchObject([
        { draft: true, tagName: 'web-v1.2.0' }
      ])
    })
  })

  it.each([
    ['merge', 'the merge commit'],
    ['squash', 'the squashed commit'],
    ['rebase', 'the last rebased commit']
  ])('tags the merge_commit_sha of a %s merge, %s', async () => {
    expect.hasAssertions()

    await createMonorepo({ 'apps/web/mise.toml': releaseTasks })
    const github = await createGitHub()
    // GitHub gives each method's commit on the base branch as merge_commit_sha
    github.addPullRequest(
      {
        head: 'release/web',
        mergeCommitSha: sha('e'),
        title: 'chore(release): web v1.2.0'
      },
      { merged: true }
    )
    await setUpAction('release/reconcile', { token: 'test-token' })

    await run()

    expect(github.repository.refs.get('tags/web-v1.2.0')).toBe(sha('e'))
  })

  it('checks every package and drafts only the latest merge into the default branch', async () => {
    expect.hasAssertions()

    await createMonorepo({
      'apps/api/mise.toml': releaseTasks,
      'apps/docs/mise.toml': releaseTasks,
      'apps/web/mise.toml': releaseTasks
    })
    const github = await createGitHub()
    github.repository.defaultBranch = 'trunk'
    github.addPullRequest(
      {
        head: 'release/web',
        mergeCommitSha: sha('1'),
        title: 'chore(release): web v1.1.0'
      },
      { merged: true }
    )
    github.addPullRequest(
      {
        head: 'release/api',
        mergeCommitSha: sha('2'),
        title: 'chore(release): api v2.0.0'
      },
      { merged: true }
    )
    github.addPullRequest(
      {
        head: 'release/web',
        mergeCommitSha: sha('3'),
        title: 'chore(release): web v1.2.0'
      },
      { merged: true }
    )
    github.addPullRequest(
      {
        base: 'maintenance',
        head: 'release/web',
        mergeCommitSha: sha('4'),
        title: 'chore(release): web v1.1.1'
      },
      { merged: true }
    )
    github.addPullRequest({
      head: 'release/docs',
      title: 'chore(release): docs v0.1.0'
    })
    await setUpAction('release/reconcile', { token: 'test-token' })

    await run()

    expect(action().failure).toBeUndefined()
    expect(releases()).toMatchObject([
      { package: 'api', sha: sha('2'), tag: 'api-v2.0.0' },
      { package: 'web', sha: sha('3'), tag: 'web-v1.2.0' }
    ])
  })

  it('shares the paginated release history across packages when drafting', async () => {
    expect.hasAssertions()

    await createMonorepo({
      'apps/api/mise.toml': releaseTasks,
      'apps/docs/mise.toml': releaseTasks,
      'apps/web/mise.toml': releaseTasks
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
    github.addRelease({ tagName: 'api-v1.1.0' })
    for (let index = 0; index < 100; index += 1) {
      github.addRelease({ draft: false, tagName: `archive-v1.0.${index}` })
    }
    github.addRelease({ draft: false, tagName: 'docs-v1.1.0' })
    await setUpAction('release/reconcile', { token: 'test-token' })

    await run()

    expect(action().failure).toBeUndefined()
    expect(github.repository.releaseListPages).toStrictEqual([1, 2])
    expect(releases()).toMatchObject([
      { package: 'api', tag: 'api-v1.1.0' },
      { package: 'web', tag: 'web-v1.1.0' }
    ])
    expect(
      github.repository.releases
        .filter(({ draft }) => draft)
        .map(({ tagName }) => tagName)
    ).toStrictEqual(['api-v1.1.0', 'web-v1.1.0'])
  })

  it('stops at the first failing package, and a rerun picks up from there', async () => {
    expect.hasAssertions()

    await createMonorepo({
      'apps/api/mise.toml': releaseTasks,
      'apps/web/mise.toml': releaseTasks
    })
    const github = await createGitHub()
    for (const name of ['api', 'web']) {
      github.addPullRequest(
        {
          head: `release/${name}`,
          mergeCommitSha: sha('b'),
          title: `chore(release): ${name} v1.2.0`
        },
        { merged: true }
      )
    }
    github.repository.refs.set('tags/web-v1.2.0', sha('c'))
    await setUpAction('release/reconcile', { token: 'test-token' })

    await run()

    expect({
      failure: action().failure,
      outputs: action().outputs
    }).toStrictEqual({
      failure: expect.stringContaining('web: Tag web-v1.2.0 is at') as string,
      outputs: {}
    })
    expect(github.repository.releases).toMatchObject([
      { draft: true, tagName: 'api-v1.2.0' }
    ])

    github.repository.refs.delete('tags/web-v1.2.0')
    await setUpAction('release/reconcile', { token: 'test-token' })

    await run()

    expect(action().failure).toBeUndefined()
    expect(releases()).toMatchObject([
      { package: 'api', tag: 'api-v1.2.0' },
      { package: 'web', tag: 'web-v1.2.0' }
    ])
    expect(github.repository.releases).toMatchObject([
      { draft: true, tagName: 'api-v1.2.0' },
      { draft: true, tagName: 'web-v1.2.0' }
    ])
  })

  it('leaves out a package whose latest release is published', async () => {
    expect.hasAssertions()

    await createMonorepo({ 'apps/web/mise.toml': releaseTasks })
    const github = await createGitHub()
    github.addPullRequest(
      {
        head: 'release/web',
        mergeCommitSha: sha('b'),
        title: 'chore(release): web v1.2.0'
      },
      { merged: true }
    )
    github.repository.refs.set('tags/web-v1.2.0', sha('b'))
    github.addRelease({ draft: false, tagName: 'web-v1.2.0' })
    await setUpAction('release/reconcile', { token: 'test-token' })

    await run()

    expect(action().failure).toBeUndefined()
    expect(releases()).toStrictEqual([])
    expect(github.repository.releases).toHaveLength(1)
  })

  it("titles a root package's release v<version>", async () => {
    expect.hasAssertions()

    await createMonorepo({
      'mise.toml': `monorepo_root = true\n\n[monorepo.projects."custom:root"]\nroot = "."\n\n[settings]\nexperimental = true\n\n${releaseTasks}`
    })
    const github = await createGitHub()
    github.addPullRequest(
      {
        head: 'release/monorepo',
        mergeCommitSha: sha('b'),
        title: 'chore(release): v1.0.0'
      },
      { merged: true }
    )
    await setUpAction('release/reconcile', { token: 'test-token' })

    await run()

    expect(action().failure).toBeUndefined()
    expect(github.repository.releases).toMatchObject([
      { name: 'v1.0.0', tagName: 'v1.0.0' }
    ])
    expect(releases()).toMatchObject([
      { package: 'monorepo', root: '.', tag: 'v1.0.0' }
    ])
  })

  describe("the merged pull request's last commit", () => {
    /** Merges web's 1.0.0 release pull request, whose last commit is `message` */
    const mergeWithCommit = async (message: string): Promise<FakeGitHub> => {
      await createMonorepo({ 'apps/web/mise.toml': releaseTasks })
      const github = await createGitHub()
      github.repository.commits.set(sha('c'), {
        additions: {},
        deletions: [],
        message,
        parent: sha('a'),
        signed: true
      })
      // The branch has since been reused, so only the pull request has it
      github.repository.refs.set('heads/release/web', sha('d'))
      github.addPullRequest(
        {
          head: 'release/web',
          headSha: sha('c'),
          mergeCommitSha: sha('b'),
          title: 'chore(release): web v1.0.0'
        },
        { merged: true }
      )
      await setUpAction('release/reconcile', { token: 'test-token' })
      return github
    }

    it('fails before tagging when it releases another version', async () => {
      expect.hasAssertions()

      const github = await mergeWithCommit(
        'chore(release): web v1.2.3\n\nCo-authored-by: Someone'
      )

      await run()

      expect(action().failure).toBe(
        'web: Release pull request #1\'s title says 1.0.0, but its release commit holds 1.2.3. Change its title to "chore(release): web v1.2.3", correct its description, which becomes the release notes, then run this again.'
      )
      expect([...github.repository.refs.keys()]).not.toContain(
        'tags/web-v1.0.0'
      )
      expect(github.repository.releases).toStrictEqual([])
    })

    it('drafts the release once the title is corrected', async () => {
      expect.hasAssertions()

      const github = await mergeWithCommit('chore(release): web v1.2.3')
      for (const pullRequest of github.repository.pullRequests) {
        pullRequest.title = 'chore(release): web v1.2.3'
      }

      await run()

      expect(action().failure).toBeUndefined()
      expect(releases()).toMatchObject([{ sha: sha('b'), version: '1.2.3' }])
    })

    it.each([
      'chore(release): web v1.0.0',
      "Merge branch 'main' into release/web",
      'docs: reword the release notes',
      'chore(release): api v1.2.3'
    ])('drafts the release when it is "%s"', async (message) => {
      expect.hasAssertions()

      await mergeWithCommit(message)

      await run()

      expect(action().failure).toBeUndefined()
      expect(releases()).toMatchObject([{ sha: sha('b'), version: '1.0.0' }])
    })
  })

  it("fails when the merged pull request's title no longer parses", async () => {
    expect.hasAssertions()

    await createMonorepo({ 'apps/web/mise.toml': releaseTasks })
    const github = await createGitHub()
    github.addPullRequest(
      { head: 'release/web', title: 'Release web 1.2.0' },
      { merged: true }
    )
    await setUpAction('release/reconcile', { token: 'test-token' })

    await run()

    expect(action().failure).toBe(
      'web: The release pull request title "Release web 1.2.0" doesn\'t read "chore(release): web v<version>"'
    )
    expect(github.repository.releases).toStrictEqual([])
  })
})
