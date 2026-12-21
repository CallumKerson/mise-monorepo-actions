/**
 * The coverage check: every project other than `custom:` ones defines the
 * gate task
 */
import type { Workspace } from '../shared/workspace.js'

/** Fails naming each non-custom project with no `gateTask` */
const checkCoverage = (workspace: Workspace, gateTask: string): void => {
  const untested = workspace.projects.filter(
    (project) =>
      !project.id.startsWith('custom:') && !project.tasks.includes(gateTask)
  )
  if (untested.length > 0) {
    const names = untested
      .map((project) => `${project.id} (${project.root})`)
      .join(', ')
    throw new Error(
      `These projects have no ${gateTask} task: ${names}. Give each one a ${gateTask} task and check that config_roots loads its mise config, or set require-task: false.`
    )
  }
}

export { checkCoverage }
