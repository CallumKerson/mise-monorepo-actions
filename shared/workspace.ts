/**
 * The Workspace: a mise monorepo's projects and their tasks, read from mise
 * once per run
 */
import { capture } from './exec.js'

interface Project {
  /** The project's ID in mise, such as `custom:web` or `node:@acme/web` */
  id: string
  /** The project's folder, relative to the monorepo's root; `.` for the root */
  root: string
  /** The project's tasks' short names, such as `test` */
  tasks: string[]
  /** The IDs of the projects it depends on directly */
  dependencies: string[]
}

/** A task in a folder that mise loads config from but that is no project */
interface ProjectlessTask {
  /** The folder, relative to the monorepo's root; `.` for the root */
  folder: string
  /** The task's short name, such as `test` */
  task: string
}

interface Workspace {
  /** The monorepo's root */
  dir: string
  projects: Project[]
  /**
   * Tasks that belong to no project. `--affected` selects them when their
   * folder changes, as tasks owned by no project
   */
  projectlessTasks: ProjectlessTask[]
}

interface GraphJson {
  projects: { id: string; root: string; dependencies: string[] }[]
}

interface TaskJson {
  name: string
}

/**
 * Splits a monorepo task name, `//apps/web:test`, into its folder,
 * `apps/web` (`.` for the root), and its short name, `test`. A folder has no
 * `:`, so the first one ends it. A global task, outside every project, gives
 * nothing.
 */
const splitTaskName = (name: string): { folder: string; task: string }[] => {
  const match = /^\/\/(?<folder>[^:]*):(?<task>.+)$/u.exec(name)
  if (match === null) {
    return []
  }
  const { folder = '', task = '' } = match.groups ?? {}
  return [{ folder: folder || '.', task }]
}

/** Reads the monorepo at `dir`'s project graph and task list from mise */
const readWorkspace = async (dir: string): Promise<Workspace> => {
  const [graphJson, tasksJson] = await Promise.all([
    capture('mise', ['tasks', 'graph', '--json'], { cwd: dir }),
    capture('mise', ['tasks', 'ls', '--all', '--json'], { cwd: dir })
  ])
  const graph = JSON.parse(graphJson) as GraphJson
  const tasksByFolder = Map.groupBy(
    (JSON.parse(tasksJson) as TaskJson[]).flatMap((task) =>
      splitTaskName(task.name)
    ),
    (task) => task.folder
  )
  const projects = graph.projects.map((project) => ({
    dependencies: project.dependencies,
    id: project.id,
    root: project.root,
    tasks: (tasksByFolder.get(project.root) ?? []).map((task) => task.task)
  }))
  const roots = new Set(projects.map((project) => project.root))
  const projectlessTasks = [...tasksByFolder]
    .filter(([folder]) => !roots.has(folder))
    .flatMap(([, projectless]) => projectless)
  return { dir, projectlessTasks, projects }
}

/**
 * The projects `project` depends on, directly or not, sorted by root. A
 * dependency mise names but has no project for is left out.
 */
const dependenciesOf = (workspace: Workspace, project: Project): Project[] => {
  const byId = new Map(workspace.projects.map((each) => [each.id, each]))
  const seen = new Set<string>()
  const pending = [...project.dependencies]
  while (pending.length > 0) {
    const id = pending.pop() ?? ''
    if (!seen.has(id) && byId.has(id)) {
      seen.add(id)
      pending.push(...(byId.get(id)?.dependencies ?? []))
    }
  }
  return [...seen]
    .flatMap((id) => byId.get(id) ?? [])
    .toSorted((first, second) => first.root.localeCompare(second.root))
}

export { dependenciesOf, readWorkspace, splitTaskName }
export type { Project, ProjectlessTask, Workspace }
