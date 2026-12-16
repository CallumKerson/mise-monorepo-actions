import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** The JSON from mise for a large monorepo can outgrow the default 1 MiB */
const maxBuffer = Number.POSITIVE_INFINITY

/**
 * Runs `command` in `cwd` and returns its stdout. On failure, throws an error
 * that holds the command line and its stderr.
 */
const capture = async (
  command: string,
  args: string[],
  cwd: string
): Promise<string> => {
  try {
    const { stdout } = await execFileAsync(command, args, { cwd, maxBuffer })
    return stdout
  } catch (error: unknown) {
    const stderr = (error as { stderr?: string }).stderr?.trim() ?? ''
    const detail = stderr === '' ? String(error) : stderr
    throw new Error(`${[command, ...args].join(' ')} failed:\n${detail}`, {
      cause: error
    })
  }
}

export { capture }
