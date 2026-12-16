/**
 * Every action that runs mise checks, before anything else, that mise is on
 * PATH and new enough
 */
import { action, setUpAction } from '../../__fixtures__/core.js'
import { createMonorepo, tasks } from '../../__fixtures__/monorepo.js'
import { describe, expect, it, vi } from 'vitest'
import { fakeMise, hideMise } from '../../__fixtures__/mise.js'
import { run as affected } from '../../affected/main.js'
import { createGitHub } from '../../__fixtures__/github.js'
import { run as draft } from '../../release/draft/main.js'
import { parse } from 'yaml'
import { run as plan } from '../../release/plan/main.js'
import { run as prepare } from '../../release/prepare/main.js'
import { readFile } from 'node:fs/promises'

vi.mock(
  import('@actions/core'),
  async () => import('../../__fixtures__/core.js')
)

// Each test builds a monorepo and may run real git and mise
vi.setConfig({ testTimeout: 30_000 })

/** A package's mise.toml with nothing to release */
const releaseTasks =
  '[tasks.next-version]\nrun = "true"\n\n[tasks.prepare-release]\nrun = "false"\n'

/** Starts a full run of affected */
const setUpAffected = async (): Promise<void> => {
  await createMonorepo({ 'apps/web/mise.toml': tasks('test') })
  await setUpAction('affected', { full: 'true' })
}

/** Starts a run of the release action in `actionDir` with `inputs` */
const setUpRelease = async (
  actionDir: string,
  inputs: Record<string, string> = {}
): Promise<void> => {
  await createMonorepo({ 'apps/web/mise.toml': releaseTasks })
  await createGitHub()
  await setUpAction(actionDir, { token: 'test-token', ...inputs })
}

/** An action, and how to start a run of it that succeeds with a new mise */
interface ActionUnderTest {
  name: string
  run: () => Promise<void>
  setUp: () => Promise<void>
}

const actions: ActionUnderTest[] = [
  {
    name: 'affected',
    run: affected,
    setUp: setUpAffected
  },
  {
    name: 'release/plan',
    run: plan,
    setUp: async () => setUpRelease('release/plan')
  },
  {
    name: 'release/prepare',
    run: prepare,
    setUp: async () => setUpRelease('release/prepare', { package: 'web' })
  },
  {
    name: 'release/draft',
    run: draft,
    setUp: async () => setUpRelease('release/draft')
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

  it.each([
    '2026.12.8 linux-x64 (2026-12-14)',
    '2026.12.10 linux-x64 (2026-12-20)',
    '2027.1.0 linux-x64 (2027-01-05)'
  ])('carries on with mise %s', async (output) => {
    expect.hasAssertions()

    await setUp()
    await fakeMise(output)

    await run()

    expect(action().failure).toBeUndefined()
  })

  it('fails quoting the output when mise --version prints no version', async () => {
    expect.hasAssertions()

    await setUp()
    await fakeMise('mise: something went wrong')

    await run()

    expect(action().failure).toBe(
      'mise --version printed "mise: something went wrong": expected it to start with a version such as 2026.12.8'
    )
    expect(action().outputs).toStrictEqual({})
  })
})

describe("cI's minimum mise", () => {
  it('is the oldest mise the actions support', async () => {
    expect.hasAssertions()

    const workflow = parse(
      await readFile(
        new URL('../../.github/workflows/ci.yaml', import.meta.url),
        'utf8'
      )
    ) as { env: { MINIMUM_MISE: string } }
    await setUpAffected()
    await fakeMise('2000.1.0 linux-x64 (2000-01-01)')

    await affected()

    expect(action().failure).toContain(
      `is older than ${workflow.env.MINIMUM_MISE}, the oldest`
    )
  })
})
