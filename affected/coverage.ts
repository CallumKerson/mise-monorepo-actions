/**
 * The coverage check: every project that CI can only check through its gate
 * task has one
 */
import type { Workspace } from '../src/workspace.js'

/**
 * Fails naming each project with no `gateTask`, other than `custom:` projects
 * and projects another project depends on, which their dependents check
 */
const checkCoverage = (workspace: Workspace, gateTask: string): void => {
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

export { checkCoverage }
