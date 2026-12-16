/**
 * The affected action checks, before anything else, that mise is on PATH and new enough
 */
import { action, setUpAction } from '../../shared/__fixtures__/core.js'
import { createMonorepo, tasks } from '../../shared/__fixtures__/monorepo.js'
import { describe, expect, it, vi } from 'vitest'
import { fakeMise, hideMise } from '../../shared/__fixtures__/mise.js'
import { run } from '../main.js'

vi.mock(
  import('@actions/core'),
  async () => import('../../shared/__fixtures__/core.js')
)

// Each test builds a monorepo with real git
vi.setConfig({ testTimeout: 30_000 })

/** Starts a full run of affected */
const setUp = async (): Promise<void> => {
  await createMonorepo({ 'apps/web/mise.toml': tasks('test') })
  await setUpAction('affected', { full: 'true' })
}

describe('affected', () => {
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
