/**
 * The affected planner: which projects a change affects, as a job matrix
 */
import { type Workspace, splitTaskName } from '../shared/workspace.js'
import { capture } from '../shared/exec.js'
import { fullRunRevisions } from './git.js'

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

/** Why mise counts a project or a task as affected */
type Reason =
  /** A changed file in the project, or in a projectless task's `sources` */
  | { type: 'changed-path' | 'changed-source'; path: string }
  /** A changed file outside the project that mise ties to it */
  | {
      type: 'included-config' | 'lockfile' | 'workspace-manifest'
      path: string
    }
  /** A changed file outside every project, which affects them all */
  | { type: 'global-path'; path: string }
  | { type: 'dependent'; dependency: string }
  /** An affected task that a projectless task depends on */
  | { type: 'affected-dependency'; task: string }

/** A project the changes affect, and why, as mise gives it */
interface AffectedProject {
  id: string
  /** The project's folder */
  root: string
  reasons: Reason[]
}

/** A folder that is no project but has an entry, and why */
interface AffectedFolder {
  root: string
  reasons: Reason[]
}

interface Plan {
  matrix: { include: MatrixEntry[] }
  /** The projects the changes affect, sorted by folder */
  projects: AffectedProject[]
  /** The folders that are no project but have an entry, sorted */
  folders: AffectedFolder[]
}

/** The task names the caller selected */
interface TaskSelection {
  /** Each folder's whole CI check; a folder without it gets no entry */
  gate: string
  /** Tasks an entry also runs when its folder defines them */
  extras: string[]
}

interface AffectedTask {
  name: string
  /** The IDs of the projects that own the task, such as `node:web` */
  projects: string[]
  /** Every task it depends on, directly or not */
  dependencies: { name: string; projects: string[] }[]
  /** Why a task in a folder that is no project is affected */
  reasons?: Reason[]
}

interface AffectedJson {
  projects: AffectedProject[]
  tasks: AffectedTask[]
}

/** A monorepo task's folder and short name, `//apps/web:test` */
const partsOf = (name: string): { folder: string; task: string } =>
  splitTaskName(name)[0] ?? { folder: '.', task: name }

/** A project ID's ecosystem, its prefix: `node:web` -> `node` */
const ecosystemOf = (id: string): string => {
  const colon = id.indexOf(':')
  return colon === -1 ? id : id.slice(0, colon)
}

/** The ecosystems of the projects that run `tasks` and their dependencies */
const ecosystemsOf = (tasks: AffectedTask[]): string =>
  [
    ...new Set(
      tasks
        .flatMap((task) => [task, ...task.dependencies])
        .flatMap((task) => task.projects)
        .map((id) => ecosystemOf(id))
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
      { cwd: dir }
    )
  ) as AffectedJson

/** A folder and its selected tasks */
type Group = [string, AffectedTask[]]

const compareFolders = ([first]: Group, [second]: Group): number =>
  first.localeCompare(second)

/** Tasks that a job runs in other folders. mise deduplicates within a job. */
const dependenciesOf = (groups: Group[]): Set<string> =>
  new Set(
    groups.flatMap(([folder, owned]) =>
      owned.flatMap((task) =>
        task.dependencies
          .map((dependency) => dependency.name)
          .filter((name) => partsOf(name).folder !== folder)
      )
    )
  )

/** When extras depend on one another's gates, break the tie by folder. */
const requiredJobs = (pending: Group[]): Group[] => {
  const dependencies = dependenciesOf(pending)
  const required = pending.filter(([, [gate]]) => !dependencies.has(gate.name))
  return required.length > 0 ? required : [pending[0]]
}

/**
 * Keep jobs whose gate no other job runs, then drop the jobs they cover.
 * Reconsider the remaining gates because a dropped job loses its extras too.
 */
const selectJobs = (groups: Group[]): Group[] => {
  let pending = groups
  const selected: Group[] = []
  while (pending.length > 0) {
    const keep = requiredJobs(pending)
    selected.push(...keep)
    const covered = dependenciesOf(keep)
    for (const [, [gate]] of keep) {
      covered.add(gate.name)
    }
    pending = pending.filter(([, [gate]]) => !covered.has(gate.name))
  }
  return selected
}

/** Only remove dependencies once we know which jobs will run them. */
const withoutDependencies = (selected: Group[]): Group[] => {
  const covered = dependenciesOf(selected)
  return selected
    .map(([folder, owned]): Group => [
      folder,
      owned.filter((task) => !covered.has(task.name))
    ])
    .filter(([, owned]) => owned.length > 0)
    .toSorted(compareFolders)
}

/**
 * Eligible folders in name order. Each starts with its gate, followed by
 * extras in input order. Dependency removal can later omit the gate.
 */
const groupByFolder = (tasks: AffectedTask[], taskNames: string[]): Group[] => {
  const order = (task: AffectedTask): number =>
    taskNames.indexOf(partsOf(task.name).task)
  return [...Map.groupBy(tasks, (task) => partsOf(task.name).folder)]
    .filter(([, owned]) => owned.some((task) => order(task) === 0))
    .map(([folder, owned]): Group => [
      folder,
      owned.toSorted((first, second) => order(first) - order(second))
    ])
    .toSorted(compareFolders)
}

/** The folders that are no project among `groups`, with their tasks' reasons */
const foldersOf = (groups: Group[]): AffectedFolder[] =>
  groups
    .filter(([, owned]) => owned.every((task) => task.projects.length === 0))
    .map(([root, owned]) => ({
      reasons: [
        ...new Map(
          owned
            .flatMap((task) => task.reasons ?? [])
            .map((reason) => [JSON.stringify(reason), reason])
        ).values()
      ],
      root
    }))

/**
 * Plans a run of the gate task over every folder that defines it, project or
 * not, and that the changes since `base` affect, or every one on a full run,
 * when `base` is empty. Each entry also runs the extra tasks its folder
 * defines.
 */
const planRun = async (
  workspace: Workspace,
  { gate, extras }: TaskSelection,
  base: string
): Promise<Plan> => {
  const defined = new Set([
    ...workspace.projects.flatMap((project) => project.tasks),
    ...workspace.projectlessTasks.map((projectless) => projectless.task)
  ])
  if (!defined.has(gate)) {
    return { folders: [], matrix: { include: [] }, projects: [] }
  }
  const selectable = [gate, ...extras].filter((name) => defined.has(name))
  const revisions =
    base === '' ? await fullRunRevisions(workspace.dir) : { base, head: 'HEAD' }
  const affected = await affectedTasks(workspace.dir, revisions, selectable)
  const eligible = groupByFolder(affected.tasks, selectable)
  const groups = withoutDependencies(selectJobs(eligible))
  return {
    folders: foldersOf(groups),
    matrix: {
      include: groups.map(([folder, owned]) => entryFor(folder, owned))
    },
    projects: affected.projects.toSorted((first, second) =>
      first.root.localeCompare(second.root)
    )
  }
}

export { planRun }
export type {
  AffectedFolder,
  AffectedProject,
  MatrixEntry,
  Plan,
  Reason,
  TaskSelection
}
