/**
 * The coverage check: every project that CI can only check through its gate
 * task has one
 */
import type { Workspace } from '../src/workspace.js'

/** Fails naming each folder with a `gateTask` that is no project */
const checkStrayTasks = (workspace: Workspace, gateTask: string): void => {
  const folders = workspace.strayTasks
    .filter((stray) => stray.task === gateTask)
    .map((stray) => stray.folder)
    .toSorted()
  if (folders.length > 0) {
    throw new Error(
      `These folders have a ${gateTask} task but are no project, so --affected can never select it: ${folders.join(', ')}. Make each one a project, or set require-task: false`
    )
  }
}

/**
 * Fails naming each project with no `gateTask`, other than `custom:` projects
 * and projects another project depends on, which their dependents check
 */
const checkProjects = (workspace: Workspace, gateTask: string): void => {
  const dependedOn = new Set(
    workspace.projects.flatMap((project) => project.dependencies)
  )
  const untested = workspace.projects.filter(
    (project) =>
      !project.tasks.includes(gateTask) &&
      !project.id.startsWith('custom:') &&
      !dependedOn.has(project.id)
  )
  if (untested.length > 0) {
    const names = untested
      .map((project) => `${project.id} (${project.root})`)
      .join(', ')
    throw new Error(
      `These projects have no ${gateTask} task, so CI would never check them: ${names}. Give each one a ${gateTask} task, or set require-task: false`
    )
  }
}

/**
 * Fails when a project has no `gateTask`, unless it is exempt, or when a
 * folder that is no project has one
 */
const checkCoverage = (workspace: Workspace, gateTask: string): void => {
  checkProjects(workspace, gateTask)
  checkStrayTasks(workspace, gateTask)
}

export { checkCoverage }
