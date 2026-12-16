/**
 * Runs a committed action entry point the way the runner does: a separate
 * Node process given the action's inputs, writing its outputs through the
 * runner's file commands
 */
import { readFile, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { parse } from 'yaml'
import path from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

interface ActionMetadata {
  inputs?: Record<string, { default?: string; required?: boolean }>
  outputs?: Record<string, unknown>
  runs: { main: string; using: string }
}

/** Run the entry declared in the manifest with the runner's file commands. */
const runEntry = async (
  action: string,
  cwd: string,
  inputs: Record<string, string> = {}
): Promise<(name: string) => string> => {
  const dir = path.resolve(import.meta.dirname, '..', '..', action)
  const output = path.join(cwd, '.git', 'action-output')
  const summary = path.join(cwd, '.git', 'action-summary')
  const metadata = parse(
    await readFile(path.join(dir, 'action.yml'), 'utf8')
  ) as ActionMetadata

  if (metadata.runs.using !== 'node24') {
    throw new Error(`${action} does not declare the Node 24 runtime`)
  }

  const env = {
    ...process.env,
    GITHUB_OUTPUT: output,
    GITHUB_STEP_SUMMARY: summary
  }
  for (const [name, spec] of Object.entries(metadata.inputs ?? {})) {
    const value = inputs[name] ?? spec.default ?? ''
    if (spec.required === true && value === '') {
      throw new Error(`${action} requires input ${name}`)
    }
    Object.assign(env, { [`INPUT_${name.toUpperCase()}`]: value })
  }
  await Promise.all([writeFile(output, ''), writeFile(summary, '')])
  try {
    await exec(process.execPath, [path.resolve(dir, metadata.runs.main)], {
      cwd,
      env
    })
  } catch (error: unknown) {
    const { stdout, stderr } = error as { stdout?: string; stderr?: string }
    throw new Error(
      `${action} failed to launch or run\n${stdout ?? ''}\n${stderr ?? ''}`,
      { cause: error }
    )
  }

  const lines = (await readFile(output, 'utf8')).split(/\r?\n/u)
  const outputs = new Map<string, string>()
  for (let line = 0; line < lines.length - 1;) {
    const [key, delimiter] = (lines[line] ?? '').split('<<')
    if (!key || !delimiter) {
      throw new Error(`${action} wrote an invalid output on line ${line + 1}`)
    }
    const end = lines.indexOf(delimiter, line + 1)
    if (end === -1) {
      throw new Error(`${action} did not close output ${key}`)
    }
    outputs.set(key, lines.slice(line + 1, end).join('\n'))
    line = end + 1
  }
  for (const name of Object.keys(metadata.outputs ?? {})) {
    if (!outputs.has(name)) {
      throw new Error(`${action} did not produce output ${name}`)
    }
  }

  return (name) => {
    const value = outputs.get(name)
    if (value === undefined) {
      throw new Error(`${action} did not produce output ${name}`)
    }
    return value
  }
}

export { runEntry }
