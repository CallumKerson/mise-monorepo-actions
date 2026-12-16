/**
 * The affected planner: which projects a change affects, as a job matrix
 */
import type { Workspace } from '../src/workspace.js'
import { capture } from '../src/exec.js'
import { fullRunRevisions } from '../src/git.js'

interface MatrixEntry {
  /** The folder its tasks run in, a project's or not */
  project: string
  /** The project's folder with `/` as `:`, safe as one cache key segment */
  'project-key': string
  /**
   * The ecosystems of the projects the entry's tasks run in, such as `node`,
   * sorted and joined with `-`
   */
  ecosystems: string
  /** What to pass to one `mise run` */
  tasks: string
}

/** A project the changes affect, and why, as mise gives it */
interface AffectedProject {
  id: string
  /** The project's folder */
  root: string
  /** Such as `{type: 'changed-path', path}` or `{type: 'dependent', dependency}` */
  reasons: Record<string, string>[]
}

interface Plan {
  matrix: { include: MatrixEntry[] }
  /** The projects the changes affect, sorted by folder */
  projects: AffectedProject[]
}

interface AffectedTask {
  name: string
  /** The IDs of the projects that own the task, such as `node:web` */
  projects: string[]
  /** Every task it depends on, directly or not */
  dependencies: { name: string; projects: string[] }[]
}

interface AffectedJson {
  projects: AffectedProject[]
  tasks: AffectedTask[]
}

/** The folder of a monorepo task, `//apps/web:test` -> `apps/web` */
const taskFolder = (name: string): string =>
  name.slice('//'.length, name.indexOf(':', '//'.length)) || '.'

/** The ecosystems of the projects that run `tasks` and their dependencies */
const ecosystemsOf = (tasks: AffectedTask[]): string =>
  [
    ...new Set(
      tasks
        .flatMap((task) => [task, ...task.dependencies])
        .flatMap((task) => task.projects)
        .map((id) => id.slice(0, id.indexOf(':')))
    )
  ]
    .toSorted()
    .join('-')

/** The matrix entry that runs `tasks`, all in `project`, in one `mise run` */
const entryFor = (project: string, tasks: AffectedTask[]): MatrixEntry => ({
  ecosystems: ecosystemsOf(tasks),
  project,
  'project-key': project.replaceAll('/', ':'),
  tasks: tasks.map((task) => task.name).join(' ::: ')
})

/**
 * Asks mise which of `taskNames` the changes between the revisions affect, in
 * one `mise run`, whose tasks are separated by `:::`
 */
const affectedTasks = async (
  dir: string,
  revisions: { base: string; head: string },
  taskNames: string[]
): Promise<AffectedJson> =>
  JSON.parse(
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
        ...taskNames.flatMap((name, index) =>
          index === 0 ? [name] : [':::', name]
        )
      ],
      dir
    )
  ) as AffectedJson

/** The tasks no other selected task runs as a dependency */
const withoutDependencies = (tasks: AffectedTask[]): AffectedTask[] => {
  const runByOthers = new Set(
    tasks.flatMap((task) =>
      task.dependencies.map((dependency) => dependency.name)
    )
  )
  return tasks.filter((task) => !runByOthers.has(task.name))
}

/**
 * One entry per project, running its selected tasks in the order `taskNames`
 * gives them
 */
const groupByProject = (
  tasks: AffectedTask[],
  taskNames: string[]
): MatrixEntry[] => {
  const order = (task: AffectedTask): number =>
    taskNames.indexOf(task.name.slice(task.name.indexOf(':', '//'.length) + 1))
  return [...Map.groupBy(tasks, (task) => taskFolder(task.name))]
    .map(([project, owned]) =>
      entryFor(
        project,
        owned.toSorted((first, second) => order(first) - order(second))
      )
    )
    .toSorted((first, second) => first.project.localeCompare(second.project))
}

/**
 * Plans a run of the gate task, the first of `taskNames`, over every folder
 * that defines it, project or not, and that the changes since `base` affect,
 * or every one on a full run, when `base` is empty. Each entry also runs the
 * other tasks its folder defines.
 */
const planRun = async (
  workspace: Workspace,
  taskNames: string[],
  base: string
): Promise<Plan> => {
  const defined = new Set([
    ...workspace.projects.flatMap((project) => project.tasks),
    ...workspace.strayTasks.map((stray) => stray.task)
  ])
  const [gateTask = ''] = taskNames
  if (!defined.has(gateTask)) {
    return { matrix: { include: [] }, projects: [] }
  }
  const selectable = taskNames.filter((name) => defined.has(name))
  const revisions =
    base === '' ? await fullRunRevisions(workspace.dir) : { base, head: 'HEAD' }
  const affected = await affectedTasks(workspace.dir, revisions, selectable)
  return {
    matrix: {
      include: groupByProject(withoutDependencies(affected.tasks), selectable)
    },
    projects: affected.projects.toSorted((first, second) =>
      first.root.localeCompare(second.root)
    )
  }
}

export { planRun }
export type { AffectedProject, MatrixEntry, Plan }
