/**
 * A fake @actions/core that keeps an action's inputs, outputs, logs and failure
 * in memory, for tests to set and read. The job summary is the real one,
 * written to a temporary file, so tests read the Markdown a workflow would
 * show.
 *
 * Use it with:
 *   vi.mock(import('@actions/core'), async () => import('../../shared/__fixtures__/core.js'))
 */
import type * as Core from '@actions/core'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { parse } from 'yaml'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { vi } from 'vitest'

const actual = await vi.importActual<typeof Core>('@actions/core')

type Level = 'debug' | 'info' | 'notice' | 'warning' | 'error'

interface Log {
  level: Level
  message: string
}

interface ActionState {
  inputs: Record<string, string>
  outputs: Record<string, string>
  logs: Log[]
  failure: string | undefined
}

const state: ActionState = {
  failure: undefined,
  inputs: {},
  logs: [],
  outputs: {}
}

const repositoryRoot = path.resolve(import.meta.dirname, '..', '..')

/*
 * The real summary remembers the first file it writes to, so every test in a
 * file shares one, emptied by setUpAction
 */
const summaryFile = path.join(
  await mkdtemp(path.join(tmpdir(), 'mise-monorepo-actions-summary-')),
  'summary.md'
)
await writeFile(summaryFile, '')

/**
 * Starts a run of the action in `actionDir` (relative to this repository),
 * with its action.yml defaults overridden by `inputs`, as the runner does
 */
const setUpAction = async (
  actionDir: string,
  inputs: Record<string, string> = {}
): Promise<void> => {
  const metadata = parse(
    await readFile(path.join(repositoryRoot, actionDir, 'action.yml'), 'utf8')
  ) as { inputs?: Record<string, { default?: string }> }
  const defaults = Object.fromEntries(
    Object.entries(metadata.inputs ?? {}).map(([name, input]) => [
      name,
      input.default ?? ''
    ])
  )
  state.inputs = { ...defaults, ...inputs }
  state.outputs = {}
  state.logs = []
  state.failure = undefined
  vi.stubEnv('GITHUB_STEP_SUMMARY', summaryFile)
  await actual.summary.emptyBuffer().clear()
}

/** The job summary the action wrote */
const summaryText = async (): Promise<string> => readFile(summaryFile, 'utf8')

/** What the action has done since setUpAction */
const action = (): Readonly<ActionState> => state

/** The messages logged at `level` */
const logged = (level: Level): string[] =>
  state.logs.filter((log) => log.level === level).map((log) => log.message)

const log =
  (level: Level) =>
  (message: string | Error): void => {
    state.logs.push({
      level,
      message: message instanceof Error ? message.message : message
    })
  }

const getInput: typeof Core.getInput = (name, options) => {
  const value = state.inputs[name] ?? ''
  if (options?.required === true && value === '') {
    throw new Error(`Input required and not supplied: ${name}`)
  }
  return options?.trimWhitespace === false ? value : value.trim()
}

const getBooleanInput: typeof Core.getBooleanInput = (name, options) => {
  const value = getInput(name, options)
  if (['true', 'True', 'TRUE'].includes(value)) {
    return true
  }
  if (['false', 'False', 'FALSE'].includes(value)) {
    return false
  }
  throw new TypeError(
    `Input does not meet YAML 1.2 "Core Schema" specification: ${name}`
  )
}

const setOutput: typeof Core.setOutput = (name, value: unknown) => {
  state.outputs[name] =
    typeof value === 'string' ? value : JSON.stringify(value)
}

const setFailed: typeof Core.setFailed = (message) => {
  state.failure = message instanceof Error ? message.message : message
}

const debug = log('debug')
const error = log('error')
const info = log('info')
const notice = log('notice')
const warning = log('warning')
const { summary } = actual

export {
  action,
  debug,
  error,
  getBooleanInput,
  getInput,
  info,
  logged,
  notice,
  setFailed,
  setOutput,
  setUpAction,
  summary,
  summaryText,
  warning
}
