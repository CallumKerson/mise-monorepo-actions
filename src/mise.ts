/**
 * The mise every action that runs mise needs: on PATH, and at least
 * `minimumMiseVersion`
 */
import { capture } from './exec.js'

/**
 * The oldest mise the actions support. mise 2026.12.8's `--affected` selects
 * tasks by their `sources` and `depends`, and in folders that are no project;
 * older mise selects fewer tasks without failing.
 */
const minimumMiseVersion = '2026.12.8'

/** A calendar version's three numbers: year, month and patch */
type VersionFields = [number, number, number]

/** The numbers of a version such as `2026.12.8` */
const fieldsOf = (text: string): VersionFields => {
  const [year = 0, month = 0, patch = 0] = text.split('.').map(Number)
  return [year, month, patch]
}

const minimumFields = fieldsOf(minimumMiseVersion)

/**
 * The version `output` starts with, such as `2026.12.8` in
 * `2026.12.8 macos-arm64 (2026-12-14)`, or null when it starts with none
 */
const parseVersion = (output: string): string | null => {
  const match = /^\d+\.\d+\.\d+(?=\s|$)/u.exec(output)
  if (match === null) {
    return null
  }
  return match[0]
}

/** Whether version `fields` comes before `other`, year, then month, then patch */
const isOlder = (fields: VersionFields, other: VersionFields): boolean => {
  const index = fields.findIndex((field, at) => field !== other[at])
  return index !== -1 && fields[index] < other[index]
}

/** Whether the error is from running a command that isn't on PATH */
const isMissingCommand = (error: unknown): boolean =>
  error instanceof Error &&
  error.cause instanceof Error &&
  'code' in error.cause &&
  error.cause.code === 'ENOENT'

/** What `mise --version` prints, trimmed */
const miseVersionOutput = async (dir: string): Promise<string> => {
  const output = await capture('mise', ['--version'], { cwd: dir }).catch(
    (error: unknown) => {
      if (isMissingCommand(error)) {
        throw new Error(
          'mise is not on PATH: install it in an earlier step, such as with jdx/mise-action',
          { cause: error }
        )
      }
      throw error
    }
  )
  return output.trim()
}

/** Fails, naming the fix, unless mise is on PATH and new enough */
const checkMise = async (dir: string): Promise<void> => {
  const output = await miseVersionOutput(dir)
  const version = parseVersion(output)
  if (version === null) {
    throw new Error(
      `mise --version printed ${JSON.stringify(output)}: expected it to start with a version such as ${minimumMiseVersion}`
    )
  }
  if (isOlder(fieldsOf(version), minimumFields)) {
    throw new Error(
      `mise ${version} is older than ${minimumMiseVersion}, the oldest these actions support: pin a newer \`version\` input on jdx/mise-action, or upgrade mise`
    )
  }
}

export { checkMise }
