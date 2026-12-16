/**
 * The affected action: plans CI with one matrix job per affected project
 */
import { type Range, chooseRange } from './range.js'
import {
  getBooleanInput,
  getInput,
  info,
  setFailed,
  setOutput
} from '@actions/core'
import { checkPreconditions } from './preconditions.js'
import { planRun } from './planner.js'
import { readWorkspace } from '../src/workspace.js'

/**
 * The `tasks` input's task names, gate task first, each once; `test` when the
 * input is blank
 */
const readTaskNames = (): string[] => {
  const names = getInput('tasks').trim().split(/\s+/u).filter(Boolean)
  return names.length > 0 ? [...new Set(names)] : ['test']
}

/** Logs what the run compares, and why */
const describeRange = (range: Range): void => {
  info(
    range.base === ''
      ? `Full run: every project counts as changed, as ${range.reason}`
      : `Comparing with ${range.base}, ${range.reason}`
  )
}

/** Plans the run for the monorepo at `dir` and sets the outputs */
const planAndOutput = async (dir: string): Promise<void> => {
  const [gateTask = 'test'] = readTaskNames()
  await checkPreconditions(dir)
  const range = await chooseRange(dir, {
    base: getInput('base'),
    full: getBooleanInput('full')
  })
  describeRange(range)
  const workspace = await readWorkspace(dir)
  const { matrix } = await planRun(workspace, gateTask, range.base)
  setOutput('matrix', matrix)
  setOutput('any', matrix.include.length > 0)
  setOutput('base', range.base)
  setOutput('changed-files', range.changedFiles)
}

const run = async (): Promise<void> => {
  try {
    await planAndOutput(process.env.GITHUB_WORKSPACE ?? process.cwd())
  } catch (error: unknown) {
    setFailed(error instanceof Error ? error : String(error))
  }
}

export { run }
