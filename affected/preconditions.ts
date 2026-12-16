/**
 * What the action needs from the workflow before it can plan: a new enough
 * mise on PATH and a checkout with full history
 */
import { checkMise } from '../shared/mise.js'
import { isShallow } from '../shared/git.js'

/** Fails with a message naming the fix when the workflow lacks either */
const checkPreconditions = async (dir: string): Promise<void> => {
  await checkMise(dir)
  if (await isShallow(dir)) {
    throw new Error(
      'The checkout is shallow: set fetch-depth: 0 on actions/checkout'
    )
  }
}

export { checkPreconditions }
