/**
 * The coverage check: every project that CI can only check through its gate
 * task has one
 */
import type { Workspace } from '../shared/workspace.js'

/**
 * The IDs of the projects with `gateTask` and of every project they depend on,
 * directly or not: those their gate tasks check
 */
const checkedProjects = (
  workspace: Workspace,
  gateTask: string
): Set<string> => {
  const byId = new Map(
    workspace.projects.map((project) => [project.id, project])
  )
  const checked = new Set<string>()
  const pending = workspace.projects
    .filter((project) => project.tasks.includes(gateTask))
    .map((project) => project.id)
  while (pending.length > 0) {
    const id = pending.pop() ?? ''
    if (!checked.has(id)) {
      checked.add(id)
      pending.push(...(byId.get(id)?.dependencies ?? []))
    }
  }
  return checked
}

/**
 * Fails naming each project with no `gateTask`, other than `custom:` projects
 * and projects a project with it depends on, which that project checks
 */
const checkCoverage = (workspace: Workspace, gateTask: string): void => {
  const checked = checkedProjects(workspace, gateTask)
  const untested = workspace.projects.filter(
    (project) => !checked.has(project.id) && !project.id.startsWith('custom:')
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
