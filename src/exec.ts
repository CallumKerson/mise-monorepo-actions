import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** The JSON from mise for a large monorepo can outgrow the default 1 MiB */
const maxBuffer = Number.POSITIVE_INFINITY

/** Where a command runs, and what it adds to the environment */
interface Place {
  cwd: string
  env?: Record<string, string>
}

/**
 * Runs `command` in `where`, a folder or a folder and environment variables
 * to add, and returns its stdout. On failure, throws an error that holds the
 * command line and its stderr.
 */
const capture = async (
  command: string,
  args: string[],
  where: string | Place
): Promise<string> => {
  const { cwd, env = {} } = typeof where === 'string' ? { cwd: where } : where
  try {
    const { stdout } = await execFileAsync(command, args, {
      cwd,
      env: { ...process.env, ...env },
      maxBuffer
    })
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
