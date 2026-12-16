import { capture } from './exec.js'

/** The paths git prints with `-z`, NUL-separated and unquoted */
const paths = async (dir: string, ...args: string[]): Promise<string[]> =>
  (
    await capture('git', ['-c', 'core.quotePath=false', ...args, '-z'], {
      cwd: dir
    })
  )
    .split('\0')
    .filter((file) => file !== '')

/**
 * The SHA of the commit `revision` names in the clone, or empty when there is
 * none. `revision` is never read as an option, even when it starts with `-`.
 */
const commitOf = async (dir: string, revision: string): Promise<string> => {
  try {
    return (
      await capture(
        'git',
        [
          'rev-parse',
          '--verify',
          '--quiet',
          '--end-of-options',
          `${revision}^{commit}`
        ],
        { cwd: dir }
      )
    ).trim()
  } catch {
    return ''
  }
}

export { commitOf, paths }
