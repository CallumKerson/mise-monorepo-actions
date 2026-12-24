/**
 * The release/publish action, driven as a workflow drives it: a fake GitHub
 * repository and a tag in, then the output and the repository's releases out
 */
import { action, setUpAction } from '../../shared/__fixtures__/core.js'
import { describe, expect, it, vi } from 'vitest'
import { createGitHub } from '../__fixtures__/github.js'
import { run } from '../publish/main.js'

vi.mock(
  import('@actions/core'),
  async () => import('../../shared/__fixtures__/core.js')
)

vi.setConfig({ testTimeout: 30_000 })

describe('release/publish', () => {
  it('publishes the draft release for the tag', async () => {
    expect.hasAssertions()

    const github = await createGitHub()
    github.addRelease({ name: 'web v1.2.0', tagName: 'web-v1.2.0' })
    await setUpAction('release/publish', {
      tag: 'web-v1.2.0',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toBeUndefined()
    expect(action().outputs.operation).toBe('published')
    expect(github.repository.releases).toMatchObject([
      { draft: false, tagName: 'web-v1.2.0' }
    ])
  })

  it('leaves a published release unchanged', async () => {
    expect.hasAssertions()

    const github = await createGitHub()
    github.addRelease({ draft: false, tagName: 'web-v1.2.0' })
    await setUpAction('release/publish', {
      tag: 'web-v1.2.0',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toBeUndefined()
    expect(action().outputs.operation).toBe('unchanged')
    expect(github.repository.releases).toMatchObject([
      { draft: false, latest: false, tagName: 'web-v1.2.0' }
    ])
  })

  it('fails when the tag has no release', async () => {
    expect.hasAssertions()

    const github = await createGitHub()
    github.addRelease({ tagName: 'web-v1.1.0' })
    await setUpAction('release/publish', {
      tag: 'web-v1.2.0',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toBe(
      "Tag web-v1.2.0 has no release to publish. Pass a tag from release/reconcile's releases output."
    )
    expect(github.repository.releases).toMatchObject([
      { draft: true, tagName: 'web-v1.1.0' }
    ])
  })

  it("leaves the latest release alone when publishing a package's release", async () => {
    expect.hasAssertions()

    const github = await createGitHub()
    github.addRelease({ draft: false, latest: true, tagName: 'v3.0.0' })
    github.addRelease({ tagName: 'web-v1.2.0' })
    await setUpAction('release/publish', {
      tag: 'web-v1.2.0',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toBeUndefined()
    expect(github.repository.releases).toMatchObject([
      { draft: false, latest: true, tagName: 'v3.0.0' },
      { draft: false, latest: false, tagName: 'web-v1.2.0' }
    ])
  })

  it("marks a root package's release latest", async () => {
    expect.hasAssertions()

    const github = await createGitHub()
    github.addRelease({ draft: false, latest: true, tagName: 'v1.0.0' })
    github.addRelease({ tagName: 'v1.1.0' })
    await setUpAction('release/publish', { tag: 'v1.1.0', token: 'test-token' })

    await run()

    expect(action().failure).toBeUndefined()
    expect(github.repository.releases).toMatchObject([
      { draft: false, latest: false, tagName: 'v1.0.0' },
      { draft: false, latest: true, tagName: 'v1.1.0' }
    ])
  })

  it.each(['v2026.12', 'v5'])('marks root release %s latest', async (tag) => {
    expect.hasAssertions()

    const github = await createGitHub()
    github.addRelease({ tagName: tag })
    await setUpAction('release/publish', { tag, token: 'test-token' })

    await run()

    expect(action().failure).toBeUndefined()
    expect(github.repository.releases).toMatchObject([
      { draft: false, latest: true, tagName: tag }
    ])
  })

  it('leaves the latest release alone for a tag that only starts like a root tag', async () => {
    expect.hasAssertions()

    const github = await createGitHub()
    github.addRelease({ draft: false, latest: true, tagName: 'v3.0.0' })
    github.addRelease({ tagName: 'v2-v1.0.0' })
    await setUpAction('release/publish', {
      tag: 'v2-v1.0.0',
      token: 'test-token'
    })

    await run()

    expect(action().failure).toBeUndefined()
    expect(github.repository.releases).toMatchObject([
      { draft: false, latest: true, tagName: 'v3.0.0' },
      { draft: false, latest: false, tagName: 'v2-v1.0.0' }
    ])
  })
})
