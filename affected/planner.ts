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

/**
 * Plans a run of `gateTask` over every project that defines it and that the
 * changes since `base` affect, or every one on a full run, when `base` is
 * empty
 */
const planRun = async (
  workspace: Workspace,
  gateTask: string,
  base: string
): Promise<Plan> => {
  if (!workspace.projects.some((project) => project.tasks.includes(gateTask))) {
    return { matrix: { include: [] } }
  }
  const revisions =
    base === '' ? await fullRunRevisions(workspace.dir) : { base, head: 'HEAD' }
  const affected = JSON.parse(
    await capture(
      'mise',
      [
        'run',
        '--affected',
        '--affected-base',
        revisions.base,
        '--affected-head',
        revisions.head,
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

export { planRun }
export type { MatrixEntry, Plan }
