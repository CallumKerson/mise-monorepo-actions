/**
 * The release/comment action, driven as a `release: published` workflow
 * drives it: a fixture monorepo, a fake GitHub repository with commits, pull
 * requests, tags and releases, and a tag in, then the outputs and the pull
 * requests' comments out
 */
import { type FakeGitHub, createGitHub } from '../__fixtures__/github.js'
import { action, setUpAction } from '../../shared/__fixtures__/core.js'
import { describe, expect, it, vi } from 'vitest'
import { createMonorepo } from '../../shared/__fixtures__/monorepo.js'
import { run } from '../comment/main.js'

vi.mock(
  import('@actions/core'),
  async () => import('../../shared/__fixtures__/core.js')
)

// Each test builds a monorepo and runs real git and mise
vi.setConfig({ testTimeout: 30_000 })

/** A package's mise.toml with both release tasks, neither of which runs */
const releaseTasks =
  '[tasks.next-version]\nrun = "false"\n\n[tasks.prepare-release]\nrun = "false"\n'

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

/** The monorepo every test but the root package's uses */
const webMonorepo = async (): Promise<void> => {
  await createMonorepo({
    'apps/api/mise.toml': releaseTasks,
    'apps/web/mise.toml': releaseTasks,
    'libs/ui/mise.toml': '',
    'mise.toml': graphConfig({
      'apps/api': [],
      'apps/web': ['libs/ui'],
      'libs/ui': []
    })
  })
}

/**
 * Merges a pull request from `head` that changes `files`, and returns its
 * number
 */
const merge = (
  github: FakeGitHub,
  files: string[],
  { base, head }: { base?: string; head: string }
): number => {
  github.commit(files, { head, ...(base !== undefined && { base }) })
  return github.repository.pullRequests.length
}

/**
 * Merges the release pull request for `name`'s `version`, tags it, and
 * publishes its release
 */
const release = (
  github: FakeGitHub,
  { name, version }: { name: string; version: string }
): void => {
  const isRoot = name === 'monorepo'
  const tag = isRoot ? `v${version}` : `${name}-v${version}`
  github.commit([isRoot ? 'CHANGELOG.md' : `apps/${name}/CHANGELOG.md`], {
    head: `release/${name}`,
    title: isRoot
      ? `chore(release): v${version}`
      : `chore(release): ${name} v${version}`
  })
  github.tag(tag)
  github.addRelease({
    draft: false,
    name: isRoot ? `v${version}` : `${name} v${version}`,
    tagName: tag
  })
}

/** The comments on pull request `number` */
const comments = (github: FakeGitHub, number: number): string[] =>
  github.repository.pullRequests.find(
    (pullRequest) => pullRequest.number === number
  )?.comments ?? []

const outputs = (): { commented: unknown; pullRequests: unknown } => ({
  commented: JSON.parse(action().outputs.commented ?? 'null'),
  pullRequests: JSON.parse(action().outputs['pull-requests'] ?? 'null')
})

const webComment = [
  'Released in [web v1.1.0](https://github.com/acme/monorepo/releases/tag/web-v1.1.0).',
  '',
  '<!-- mise-monorepo-actions:released:web-v1.1.0 -->'
].join('\n')

describe('release/comment', () => {
  it('comments on each pull request since the last release that changes the package or a dependency', async () => {
    expect.hasAssertions()

    await webMonorepo()
    const github = await createGitHub()
    const older = merge(github, ['apps/web/old.ts'], { head: 'feat/old' })
    release(github, { name: 'web', version: '1.0.0' })
    const web = merge(github, ['apps/web/page.ts'], { head: 'feat/page' })
    const ui = merge(github, ['libs/ui/button.ts'], { head: 'feat/button' })
    const api = merge(github, ['apps/api/route.ts'], { head: 'feat/route' })
    release(github, { name: 'api', version: '2.0.0' })
    // A stack's upper layer merges into the branch below it
    const layer = merge(github, ['apps/web/form.ts'], {
      base: 'feat/page',
      head: 'feat/form'
    })
    release(github, { name: 'web', version: '1.1.0' })
    await setUpAction('release/comment', {
      tag: 'web-v1.1.0',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toBeUndefined()
    expect(outputs()).toStrictEqual({
      commented: [web, ui, layer],
      pullRequests: [web, ui, layer]
    })
    expect({
      api: comments(github, api),
      layer: comments(github, layer),
      older: comments(github, older),
      ui: comments(github, ui),
      web: comments(github, web)
    }).toStrictEqual({
      api: [],
      layer: [webComment],
      older: [],
      ui: [webComment],
      web: [webComment]
    })
    expect(
      github.repository.pullRequests
        .filter((pullRequest) => pullRequest.head.startsWith('release/'))
        .flatMap((pullRequest) => pullRequest.comments)
    ).toStrictEqual([])
  })

  it('comments only once when run again', async () => {
    expect.hasAssertions()

    await webMonorepo()
    const github = await createGitHub()
    release(github, { name: 'web', version: '1.0.0' })
    const web = merge(github, ['apps/web/page.ts'], { head: 'feat/page' })
    release(github, { name: 'web', version: '1.1.0' })
    await setUpAction('release/comment', {
      tag: 'web-v1.1.0',
      token: 'test-token'
    })
    await run()
    await setUpAction('release/comment', {
      tag: 'web-v1.1.0',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toBeUndefined()
    expect(outputs()).toStrictEqual({ commented: [], pullRequests: [web] })
    expect(comments(github, web)).toStrictEqual([webComment])
  })

  it('comments on none for a first release', async () => {
    expect.hasAssertions()

    await webMonorepo()
    const github = await createGitHub()
    const web = merge(github, ['apps/web/page.ts'], { head: 'feat/page' })
    release(github, { name: 'web', version: '1.1.0' })
    await setUpAction('release/comment', {
      tag: 'web-v1.1.0',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toBeUndefined()
    expect(outputs()).toStrictEqual({ commented: [], pullRequests: [] })
    expect(comments(github, web)).toStrictEqual([])
  })

  it('takes the release before the tag, not the latest, as the previous one', async () => {
    expect.hasAssertions()

    await webMonorepo()
    const github = await createGitHub()
    release(github, { name: 'web', version: '1.0.0' })
    const web = merge(github, ['apps/web/page.ts'], { head: 'feat/page' })
    release(github, { name: 'web', version: '1.1.0' })
    const later = merge(github, ['apps/web/later.ts'], { head: 'feat/later' })
    release(github, { name: 'web', version: '1.2.0' })
    await setUpAction('release/comment', {
      tag: 'web-v1.1.0',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toBeUndefined()
    expect(outputs()).toStrictEqual({ commented: [web], pullRequests: [web] })
    expect(comments(github, later)).toStrictEqual([])
  })

  it("comments on every pull request since a root package's last release", async () => {
    expect.hasAssertions()

    await createMonorepo({
      'libs/ui/mise.toml': '',
      'mise.toml': graphConfig({ 'libs/ui': [] }, releaseTasks)
    })
    const github = await createGitHub()
    release(github, { name: 'monorepo', version: '1.0.0' })
    const ui = merge(github, ['libs/ui/button.ts'], { head: 'feat/button' })
    const docs = merge(github, ['README.md'], { head: 'docs/readme' })
    release(github, { name: 'monorepo', version: '1.1.0' })
    await setUpAction('release/comment', {
      tag: 'v1.1.0',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toBeUndefined()
    expect(outputs()).toStrictEqual({
      commented: [ui, docs],
      pullRequests: [ui, docs]
    })
    expect(comments(github, docs)).toStrictEqual([
      'Released in [v1.1.0](https://github.com/acme/monorepo/releases/tag/v1.1.0).\n\n<!-- mise-monorepo-actions:released:v1.1.0 -->'
    ])
  })

  it.each([
    { previous: '2026.11', version: '2026.12' },
    { previous: '4.9.1', version: '5' }
  ])(
    'comments on the pull requests in $version since $previous',
    async ({ previous, version }) => {
      expect.hasAssertions()

      await webMonorepo()
      const github = await createGitHub()
      merge(github, ['apps/web/old.ts'], { head: 'feat/old' })
      release(github, { name: 'web', version: previous })
      const page = merge(github, ['apps/web/page.ts'], { head: 'feat/page' })
      release(github, { name: 'web', version })
      await setUpAction('release/comment', {
        tag: `web-v${version}`,
        token: 'test-token'
      })

      await run()

      expect(action().failure).toBeUndefined()
      expect(outputs()).toStrictEqual({
        commented: [page],
        pullRequests: [page]
      })
    }
  )

  it('reads every page of a release with more than a hundred commits on each path', async () => {
    expect.hasAssertions()

    await webMonorepo()
    const github = await createGitHub()
    release(github, { name: 'web', version: '1.0.0' })
    const numbers = Array.from({ length: 250 }, (_each, index) =>
      merge(
        github,
        [index % 2 === 0 ? `apps/web/${index}.ts` : `libs/ui/${index}.ts`],
        { head: `feat/${index}` }
      )
    )
    release(github, { name: 'web', version: '1.1.0' })
    await setUpAction('release/comment', {
      tag: 'web-v1.1.0',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toBeUndefined()
    expect(outputs().pullRequests).toStrictEqual(numbers)
  })

  it("fails for a tag that is no package's", async () => {
    expect.hasAssertions()

    await webMonorepo()
    await createGitHub()
    await setUpAction('release/comment', {
      tag: 'docs-v1.0.0',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toBe("Tag docs-v1.0.0 is no package's release tag")
  })

  it('fails for a release that is still a draft', async () => {
    expect.hasAssertions()

    await webMonorepo()
    const github = await createGitHub()
    github.addRelease({ tagName: 'web-v1.1.0' })
    await setUpAction('release/comment', {
      tag: 'web-v1.1.0',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toBe(
      'Tag web-v1.1.0 has no published release to announce'
    )
  })
})
