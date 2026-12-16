/**
 * The tools test jobs can skip: those in a mise config file the caller names,
 * such as one holding only the linters, for `MISE_DISABLE_TOOLS`
 */
import { type TomlTable, parse } from 'smol-toml'
import path from 'node:path'
import { readFile } from 'node:fs/promises'

/** The mise config `text` from `file`, parsed */
const parseConfig = (text: string, file: string): TomlTable => {
  try {
    return parse(text)
  } catch (error: unknown) {
    throw new Error(
      `The disable-tools-file input, ${file}, is no valid TOML: ${String(error)}`,
      { cause: error }
    )
  }
}

/**
 * The tools in the mise config file at `file`, relative to `dir`,
 * comma-separated; empty when `file` is empty
 */
const readDisableTools = async (dir: string, file: string): Promise<string> => {
  if (file === '') {
    return ''
  }
  const text = await readFile(path.resolve(dir, file), 'utf8').catch(
    (error: unknown) => {
      throw new Error(
        `The disable-tools-file input, ${file}, is no file in the checkout`,
        { cause: error }
      )
    }
  )
  const config = parseConfig(text, file)
  const tools = config.tools ?? {}
  if (typeof tools !== 'object' || Array.isArray(tools)) {
    throw new TypeError(`The tools in ${file} are not a table`)
  }
  return Object.keys(tools).join(',')
}

export { readDisableTools }
