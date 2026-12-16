/**
 * The affected action: plans CI with one matrix job per affected project
 */
import { getInput, info, setFailed, setOutput } from '@actions/core'
import { planFullRun } from './planner.js'
import { readWorkspace } from '../src/workspace.js'

/**
 * The `tasks` input's task names, gate task first, each once; `test` when the
 * input is blank
 */
const readTaskNames = (): string[] => {
  const names = getInput('tasks').trim().split(/\s+/u).filter(Boolean)
  return names.length > 0 ? [...new Set(names)] : ['test']
}

const run = async (): Promise<void> => {
  try {
    const [gateTask = 'test'] = readTaskNames()
    const workspace = await readWorkspace(
      process.env.GITHUB_WORKSPACE ?? process.cwd()
    )
    info('Full run: every project counts as changed')
    const plan = await planFullRun(workspace, gateTask)
    setOutput('matrix', plan.matrix)
    setOutput('any', plan.matrix.include.length > 0)
  } catch (error: unknown) {
    setFailed(error instanceof Error ? error : String(error))
  }
}

export { run }
