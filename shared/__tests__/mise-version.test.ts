/**
 * The checkMise function passes only when mise is on PATH and new enough, and otherwise
 * fails naming the fix
 */
import { describe, expect, it, vi } from 'vitest'
import { fakeMise, hideMise } from '../../__fixtures__/mise.js'
import { checkMise } from '../mise.js'
import { parse } from 'yaml'
import { readFile } from 'node:fs/promises'

// Each test starts a fake mise
vi.setConfig({ testTimeout: 30_000 })

describe('the mise check', () => {
  it('fails naming the fix when mise is not on PATH', async () => {
    expect.hasAssertions()

    await hideMise()

    await expect(checkMise(process.cwd())).rejects.toThrow(
      'mise is not on PATH: install it in an earlier step, such as with jdx/mise-action'
    )
  })

  it('fails naming the fix when mise is older than the minimum', async () => {
    expect.hasAssertions()

    await fakeMise('2026.12.7 linux-x64 (2026-12-10)')

    await expect(checkMise(process.cwd())).rejects.toThrow(
      'mise 2026.12.7 is older than 2026.12.8, the oldest these actions support: pin a newer `version` input on jdx/mise-action, or upgrade mise'
    )
  })

  it.each([
    '2026.12.8 linux-x64 (2026-12-14)',
    '2026.12.10 linux-x64 (2026-12-20)',
    '2027.1.0 linux-x64 (2027-01-05)'
  ])('passes with mise %s', async (output) => {
    expect.hasAssertions()

    await fakeMise(output)

    await expect(checkMise(process.cwd())).resolves.toBeUndefined()
  })

  it('fails quoting the output when mise --version prints no version', async () => {
    expect.hasAssertions()

    await fakeMise('mise: something went wrong')

    await expect(checkMise(process.cwd())).rejects.toThrow(
      'mise --version printed "mise: something went wrong": expected it to start with a version such as 2026.12.8'
    )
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
    await fakeMise('2000.1.0 linux-x64 (2000-01-01)')

    await expect(checkMise(process.cwd())).rejects.toThrow(
      `is older than ${workflow.env.MINIMUM_MISE}, the oldest`
    )
  })
})
