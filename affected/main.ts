/**
 * The affected action: plans CI with one matrix job per affected project
 */
import { type Plan, type TaskSelection, planRun } from './planner.js'
import { type Range, chooseRange } from './range.js'
import { type Workspace, readWorkspace } from '../shared/workspace.js'
import {
  getBooleanInput,
  getInput,
  info,
  setFailed,
  setOutput
} from '@actions/core'
import { checkCoverage } from './coverage.js'
import { checkPreconditions } from './preconditions.js'
import { codeqlLanguages } from './languages.js'
import { readDisableTools } from './disable-tools.js'
import { writeSummary } from './summary.js'

/**
 * The `tasks` input's task names, each once: the first is the gate task, `test`
 * when the input is blank
 */
const readTasks = (): TaskSelection => {
  const names = getInput('tasks').trim().split(/\s+/u).filter(Boolean)
  const [gate = 'test', ...extras] = [...new Set(names)]
  return { extras, gate }
}

/** What the run compares, and why */
const describeRange = (range: Range): string =>
  range.base === ''
    ? `Full run: every project counts as changed, as ${range.reason}`
    : `Comparing with ${range.base}, ${range.reason}`

/**
 * Sets the outputs for a run that compares `range` and runs `matrix`, letting
 * test jobs skip `disableTools`
 */
const setOutputs = (
  range: Range,
  { matrix }: Plan,
  disableTools: string
): void => {
  setOutput('matrix', matrix)
  setOutput('any', matrix.include.length > 0)
  setOutput('base', range.base)
  setOutput('changed-files', range.changedFiles)
  setOutput('languages', codeqlLanguages(range.changedFiles))
  setOutput('disable-tools', disableTools)
}

/**
 * Reads the monorepo at `dir`, failing when a non-custom project has no `gateTask`
 * unless require-task is false
 */
const readCheckedWorkspace = async (
  dir: string,
  gateTask: string
): Promise<Workspace> => {
  const workspace = await readWorkspace(dir)
  if (getBooleanInput('require-task')) {
    checkCoverage(workspace, gateTask)
  }
  return workspace
}

/** Plans the run for the monorepo at `dir` and sets the outputs */
const planAndOutput = async (dir: string): Promise<void> => {
  await checkPreconditions(dir)
  const tasks = readTasks()
  const disableTools = await readDisableTools(
    dir,
    getInput('disable-tools-file')
  )
  const range = await chooseRange(dir, {
    base: getInput('base'),
    full: getBooleanInput('full')
  })
  const rangeText = describeRange(range)
  info(rangeText)
  const workspace = await readCheckedWorkspace(dir, tasks.gate)
  const result = await planRun(workspace, tasks, range.base)
  setOutputs(range, result, disableTools)
  await writeSummary(rangeText, result, range.base === '')
}

const run = async (): Promise<void> => {
  try {
    await planAndOutput(process.env.GITHUB_WORKSPACE ?? process.cwd())
  } catch (error: unknown) {
    setFailed(error instanceof Error ? error : String(error))
  }
}

export { run }
