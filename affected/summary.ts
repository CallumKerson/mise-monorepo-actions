/**
 * The job summary: which projects the run counts as affected, and why
 */
import type { AffectedProject } from './planner.js'
import { summary } from '@actions/core'

/** One of mise's reasons for a project being affected, as prose */
const describeReason = (reason: Record<string, string>): string => {
  const { type = '', ...details } = reason
  switch (type) {
    case 'changed-path': {
      return `changed \`${details.path ?? ''}\``
    }
    case 'dependent': {
      return `depends on \`${details.dependency ?? ''}\``
    }
    case 'global-path': {
      return `\`${details.path ?? ''}\` affects every project`
    }
    default: {
      return [type, ...Object.values(details)].join(' ')
    }
  }
}

/** A list item for `project`, with its reasons unless it is a full run */
const describeProject = (project: AffectedProject, full: boolean): string => {
  const name = `- \`${project.root}\` (\`${project.id}\`)`
  return full
    ? name
    : `${name}: ${project.reasons.map((reason) => describeReason(reason)).join(', ')}`
}

/**
 * Writes the job summary: what the run compares, in `rangeText`, then each
 * affected project, with its reasons unless the run is `full`
 */
const writeSummary = async (
  rangeText: string,
  projects: AffectedProject[],
  full: boolean
): Promise<void> => {
  const list =
    projects.length === 0
      ? 'No project is affected.'
      : projects.map((project) => describeProject(project, full)).join('\n')
  await summary
    .addRaw(`## Affected projects\n\n${rangeText}.\n\n${list}\n`)
    .write()
}

export { writeSummary }
