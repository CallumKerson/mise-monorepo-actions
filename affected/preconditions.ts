/**
 * What the action needs from the workflow before it can plan: mise on PATH and
 * a checkout with full history
 */
import { capture } from '../src/exec.js'
import { isShallow } from '../src/git.js'

/** Whether the error is from running a command that isn't on PATH */
const isMissingCommand = (error: unknown): boolean =>
  error instanceof Error &&
  (error.cause as { code?: string } | undefined)?.code === 'ENOENT'

/** Fails with a message naming the fix when the workflow lacks either */
const checkPreconditions = async (dir: string): Promise<void> => {
  try {
    await capture('mise', ['--version'], { cwd: dir })
  } catch (error: unknown) {
    if (isMissingCommand(error)) {
      throw new Error(
        'mise is not on PATH: install it in an earlier step, such as with jdx/mise-action',
        { cause: error }
      )
    }
    throw error
  }
  if (await isShallow(dir)) {
    throw new Error(
      'The checkout is shallow: set fetch-depth: 0 on actions/checkout'
    )
  }
}

export { checkPreconditions }
