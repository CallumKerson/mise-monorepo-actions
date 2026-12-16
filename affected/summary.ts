/**
 * The job summary: which projects the run counts as affected, and why
 */
import type { Plan, Reason } from './planner.js'
import { summary } from '@actions/core'

/** One of mise's reasons for a project being affected, as prose */
const describeReason = (reason: Reason): string => {
  switch (reason.type) {
    case 'changed-path': {
      return `changed \`${reason.path}\``
    }
    case 'dependent': {
      return `depends on \`${reason.dependency}\``
    }
    case 'global-path': {
      return `\`${reason.path}\` affects every project`
    }
    default: {
      // A reason newer than this action: show it as mise gives it
      return JSON.stringify(reason satisfies never)
    }
  }
}

/** A list item for a folder, with its reasons unless it is a full run */
const describeFolder = (
  { name, reasons }: { name: string; reasons: Reason[] },
  full: boolean
): string =>
  full
    ? `- ${name}`
    : `- ${name}: ${reasons.map((reason) => describeReason(reason)).join(', ')}`

/**
 * Writes the job summary: what the run compares, in `rangeText`, then each
 * affected project and each folder that is no project but has an entry, with
 * their reasons unless the run is `full`
 */
const writeSummary = async (
  rangeText: string,
  { projects, folders }: Plan,
  full: boolean
): Promise<void> => {
  const items = [
    ...projects.map((project) => ({
      name: `\`${project.root}\` (\`${project.id}\`)`,
      reasons: project.reasons,
      root: project.root
    })),
    ...folders.map((folder) => ({
      name: `\`${folder.root}\` (no project)`,
      reasons: folder.reasons,
      root: folder.root
    }))
  ].toSorted((first, second) => first.root.localeCompare(second.root))
  const list =
    items.length === 0
      ? 'No project is affected.'
      : items.map((item) => describeFolder(item, full)).join('\n')
  await summary
    .addRaw(`## Affected projects\n\n${rangeText}.\n\n${list}\n`)
    .write()
}

export { writeSummary }
