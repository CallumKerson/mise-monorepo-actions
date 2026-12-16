/**
 * The affected planner: which projects a change affects, as a job matrix
 */
import { type Workspace, splitTaskName } from '../src/workspace.js'
import { capture } from '../src/exec.js'
import { fullRunRevisions } from '../src/git.js'

interface MatrixEntry {
  /** The project's folder */
  project: string
  /** What to pass to one `mise run` */
  tasks: string
}

interface Plan {
  matrix: { include: MatrixEntry[] }
}

interface AffectedJson {
  tasks: { name: string }[]
}

/** Plans a full run of `gateTask` over every project that defines it */
const planFullRun = async (
  workspace: Workspace,
  gateTask: string
): Promise<Plan> => {
  if (!workspace.projects.some((project) => project.tasks.includes(gateTask))) {
    return { matrix: { include: [] } }
  }
  const { base, head } = await fullRunRevisions(workspace.dir)
  const affected = JSON.parse(
    await capture(
      'mise',
      [
        'run',
        '--affected',
        '--affected-base',
        base,
        '--affected-head',
        head,
        '--affected-json',
        gateTask
      ],
      workspace.dir
    )
  ) as AffectedJson
  const include = affected.tasks
    .flatMap((task) =>
      splitTaskName(task.name).map(({ folder }) => ({
        project: folder,
        tasks: task.name
      }))
    )
    .toSorted((first, second) => first.project.localeCompare(second.project))
  return { matrix: { include } }
}

export { planFullRun }
export type { MatrixEntry, Plan }
