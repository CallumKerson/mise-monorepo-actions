/**
 * Every release action that runs mise checks, before anything else, that
 * mise is on PATH and new enough. release/publish runs no mise.
 */
import { action, setUpAction } from '../../shared/__fixtures__/core.js'
import { describe, expect, it, vi } from 'vitest'
import { fakeMise, hideMise } from '../../shared/__fixtures__/mise.js'
import { createGitHub } from '../__fixtures__/github.js'
import { createMonorepo } from '../../shared/__fixtures__/monorepo.js'
import { run as plan } from '../plan/main.js'
import { run as propose } from '../propose/main.js'
import { run as reconcile } from '../reconcile/main.js'

vi.mock(
  import('@actions/core'),
  async () => import('../../shared/__fixtures__/core.js')
)

// Each test builds a monorepo with real git
vi.setConfig({ testTimeout: 30_000 })

/** A package's mise.toml with nothing to release */
const releaseTasks =
  '[tasks.next-version]\nrun = "true"\n\n[tasks.prepare-release]\nrun = "false"\n'

/** Starts a run of the release action in `actionDir` with `inputs` */
const setUpRelease = async (
  actionDir: string,
  inputs: Record<string, string> = {}
): Promise<void> => {
  await createMonorepo({ 'apps/web/mise.toml': releaseTasks })
  await createGitHub()
  await setUpAction(actionDir, { token: 'test-token', ...inputs })
}

/** An action, and how to start a run of it */
interface ActionUnderTest {
  name: string
  run: () => Promise<void>
  setUp: () => Promise<void>
}

const actions: ActionUnderTest[] = [
  {
    name: 'release/plan',
    run: plan,
    setUp: async () => setUpRelease('release/plan')
  },
  {
    name: 'release/propose',
    run: propose,
    setUp: async () => setUpRelease('release/propose', { package: 'web' })
  },
  {
    name: 'release/reconcile',
    run: reconcile,
    setUp: async () => setUpRelease('release/reconcile')
  }
]

describe.each(actions)('$name', ({ run, setUp }) => {
  it('fails naming the fix when mise is not on PATH', async () => {
    expect.hasAssertions()

    await setUp()
    await hideMise()

    await run()

    expect(action().failure).toBe(
      'mise is not on PATH: install it in an earlier step, such as with jdx/mise-action'
    )
    expect(action().outputs).toStrictEqual({})
  })

  it('fails naming the fix when mise is older than the minimum', async () => {
    expect.hasAssertions()

    await setUp()
    await fakeMise('2026.12.7 linux-x64 (2026-12-10)')

    await run()

    expect(action().failure).toBe(
      'mise 2026.12.7 is older than 2026.12.8, the oldest these actions support: pin a newer `version` input on jdx/mise-action, or upgrade mise'
    )
    expect(action().outputs).toStrictEqual({})
  })
})
