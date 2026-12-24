/**
 * The five committed release dist/ entry points run as GitHub runs them,
 * through a whole release
 */
import { describe, expect, it, vi } from 'vitest'
import { createGitHub } from '../__fixtures__/github.js'
import { createMonorepo } from '../../shared/__fixtures__/monorepo.js'
import { runEntry } from '../../shared/__fixtures__/entry.js'

// Builds a monorepo and runs real git and mise
vi.setConfig({ testTimeout: 30_000 })

describe('committed release entry points', () => {
  it('run in turn through a release', async () => {
    expect.hasAssertions()

    const token = 'test-token'
    const version = '1.2.0'
    const tag = `web-v${version}`
    const repo = await createMonorepo({
      'web/index.ts': 'export {}',
      'web/mise.toml': [
        '[tasks.next-version]',
        `run = "echo ${version}"`,
        '[tasks.prepare-release]',
        'run = \'echo "$RELEASE_VERSION" > VERSION && echo "Release notes"\'',
        ''
      ].join('\n')
    })
    const github = await createGitHub()
    github.repository.refs.set(
      'heads/main',
      await repo.git('rev-parse', 'HEAD')
    )

    const plan = await runEntry('release/plan', repo.dir, { token })

    expect(JSON.parse(plan('releases'))).toStrictEqual([
      { package: 'web', root: 'web', version }
    ])

    const propose = await runEntry('release/propose', repo.dir, {
      package: 'web',
      token
    })

    const [pr] = github.repository.pullRequests
    if (pr === undefined) {
      throw new Error('release/propose did not create a pull request')
    }

    expect({
      number: propose('pull-request-number'),
      operation: propose('operation'),
      pr
    }).toMatchObject({
      number: '1',
      operation: 'created',
      pr: {
        base: 'main',
        body: 'Release notes',
        head: 'release/web',
        title: `chore(release): web v${version}`
      }
    })

    // Simulate the merge on the default branch before starting a new workflow.
    const sha = await repo.commit({ 'web/VERSION': `${version}\n` }, pr.title)
    pr.mergedAt = '2026-01-01T00:01:00Z'
    pr.mergeCommitSha = sha
    pr.state = 'closed'
    github.repository.refs.set('heads/main', sha)

    const reconcile = await runEntry('release/reconcile', repo.dir, { token })

    expect({
      output: JSON.parse(reconcile('releases')),
      releases: github.repository.releases,
      tagSha: github.repository.refs.get(`tags/${tag}`)
    }).toMatchObject({
      output: [
        {
          package: 'web',
          sha,
          tag,
          url: `https://github.com/${github.repository.owner}/${github.repository.name}/releases/tag/${tag}`,
          version
        }
      ],
      releases: [{ body: pr.body, draft: true, tagName: tag }],
      tagSha: sha
    })

    const publish = await runEntry('release/publish', repo.dir, { tag, token })

    expect({
      operation: publish('operation'),
      releases: github.repository.releases
    }).toMatchObject({
      operation: 'published',
      releases: [{ draft: false, latest: false, tagName: tag }]
    })

    // A first release has no earlier one to collect pull requests since
    const comment = await runEntry('release/comment', repo.dir, { tag, token })

    expect({
      commented: JSON.parse(comment('commented')),
      pullRequests: JSON.parse(comment('pull-requests'))
    }).toStrictEqual({ commented: [], pullRequests: [] })
  })
})
