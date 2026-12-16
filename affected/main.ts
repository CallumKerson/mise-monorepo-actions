/**
 * The affected action: plans CI with one matrix job per affected project
 */
import { type Plan, planRun } from './planner.js'
import { type Range, chooseRange } from './range.js'
import {
  getBooleanInput,
  getInput,
  info,
  setFailed,
  setOutput
} from '@actions/core'
import { checkCoverage } from './coverage.js'
import { checkPreconditions } from './preconditions.js'
import { readWorkspace } from '../src/workspace.js'
import { writeSummary } from './summary.js'

/**
 * The `tasks` input's task names, gate task first, each once; `test` when the
 * input is blank
 */
const readTaskNames = (): string[] => {
  const names = getInput('tasks').trim().split(/\s+/u).filter(Boolean)
  return names.length > 0 ? [...new Set(names)] : ['test']
}

/** What the run compares, and why */
const describeRange = (range: Range): string =>
  range.base === ''
    ? `Full run: every project counts as changed, as ${range.reason}`
    : `Comparing with ${range.base}, ${range.reason}`

/** Sets the outputs for a run that compares `range` and runs `matrix` */
const setOutputs = (range: Range, { matrix }: Plan): void => {
  setOutput('matrix', matrix)
  setOutput('any', matrix.include.length > 0)
  setOutput('base', range.base)
  setOutput('changed-files', range.changedFiles)
}

/** Plans the run for the monorepo at `dir` and sets the outputs */
const planAndOutput = async (dir: string): Promise<void> => {
  const taskNames = readTaskNames()
  await checkPreconditions(dir)
  const range = await chooseRange(dir, {
    base: getInput('base'),
    full: getBooleanInput('full')
  })
  info(describeRange(range))
  const workspace = await readWorkspace(dir)
  if (getBooleanInput('require-task')) {
    checkCoverage(workspace, taskNames[0] ?? '')
  }
  const result = await planRun(workspace, taskNames, range.base)
  setOutputs(range, result)
  await writeSummary(describeRange(range), result.projects, range.base === '')
}

const run = async (): Promise<void> => {
  try {
    await planAndOutput(process.env.GITHUB_WORKSPACE ?? process.cwd())
  } catch (error: unknown) {
    setFailed(error instanceof Error ? error : String(error))
  }
}

export { run }
