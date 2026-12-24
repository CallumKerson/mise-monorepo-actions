/**
 * The job summary: which projects the run counts as affected, and why
 */
import type { Plan, Reason } from './planner.js'
import { splitTaskName } from '../shared/workspace.js'
import { summary } from '@actions/core'

/** The most files the note on files that affect every project lists */
const MAX_GLOBAL_FILES = 10
/** The most changed files a table row lists */
const MAX_ROW_FILES = 3
/** The most arrows in the chart: past this it is too dense to read */
const MAX_ARROWS = 50

/** A project, or a folder that is no project but has an entry */
interface Item {
  root: string
  isProject: boolean
  /**
   * The changed files that affect it, other than those that affect every
   * project: its own, and shared ones such as a config file it includes
   */
  changed: string[]
  /** The affected folders it depends on */
  dependencies: string[]
}

const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? '' : 's'}`

/** `values` as code, with a count in place of any past `limit` */
const codeList = (values: string[], limit = values.length): string[] => {
  const shown = values.slice(0, limit).map((value) => `\`${value}\``)
  const hidden = values.length - shown.length
  return hidden > 0 ? [...shown, `+${hidden} more`] : shown
}

/** The changed file `reason` names, unless it affects every project */
const changedBy = (reason: Reason): string[] =>
  'path' in reason && reason.type !== 'global-path' ? [reason.path] : []

/** The folder `reason` says to depend on, given each project ID's folder */
const dependencyOf = (reason: Reason, roots: Map<string, string>): string[] => {
  if (reason.type === 'dependent') {
    return [roots.get(reason.dependency) ?? reason.dependency]
  }
  return reason.type === 'affected-dependency'
    ? [splitTaskName(reason.task)[0]?.folder ?? reason.task]
    : []
}

/** The plan's projects and folders, sorted by folder */
const itemsOf = ({ projects, folders }: Plan): Item[] => {
  const roots = new Map(projects.map(({ id, root }) => [id, root]))
  const itemOf = (
    { root, reasons }: { root: string; reasons: Reason[] },
    isProject: boolean
  ): Item => ({
    changed: [...new Set(reasons.flatMap((reason) => changedBy(reason)))],
    dependencies: [
      ...new Set(reasons.flatMap((reason) => dependencyOf(reason, roots)))
    ].filter((dependency) => dependency !== root),
    isProject,
    root
  })
  return [
    ...projects.map((project) => itemOf(project, true)),
    ...folders.map((folder) => itemOf(folder, false))
  ].toSorted((first, second) => first.root.localeCompare(second.root))
}

/** The changed files that affect every project */
const globalFilesOf = ({ projects, folders }: Plan): string[] => [
  ...new Set(
    [...projects, ...folders]
      .flatMap(({ reasons }) => reasons)
      .flatMap((reason) => (reason.type === 'global-path' ? [reason.path] : []))
  )
]

const heading = ({ projects, folders }: Plan): string => {
  const others =
    folders.length === 0 ? '' : ` and ${plural(folders.length, 'other folder')}`
  return `## ${plural(projects.length, 'affected project')}${others}`
}

const globalNote = (files: string[]): string => {
  const subject = files.length === 1 ? 'file affects' : 'files affect'
  return [
    '> [!NOTE]',
    `> **Every project is affected**, because the following ${subject} all projects:`,
    '>',
    ...codeList(files, MAX_GLOBAL_FILES).map((file) => `> - ${file}`)
  ].join('\n')
}

/** A table of `items`, leaving out any column that would be empty */
const table = (items: Item[]): string => {
  const columns = [
    {
      cells: items.map(
        ({ root, isProject }) =>
          `\`${root}\`${isProject ? '' : ' (no project)'}`
      ),
      title: 'Project'
    },
    {
      cells: items.map(({ changed }) =>
        codeList(changed, MAX_ROW_FILES).join('<br>')
      ),
      title: 'Changed files'
    },
    {
      cells: items.map(({ dependencies }) =>
        codeList(dependencies).join('<br>')
      ),
      title: 'Depends on'
    }
  ].filter(({ cells }) => cells.some(Boolean))
  const rows = [
    columns.map(({ title }) => title),
    columns.map(() => '---'),
    ...items.map((_item, index) =>
      columns.map(({ cells }) => cells[index].replaceAll('|', String.raw`\|`))
    )
  ]
  return rows.map((cells) => `| ${cells.join(' | ')} |`).join('\n')
}

/**
 * A chart of how the changes spread, with an arrow from each project to those
 * that depend on it. Projects with no arrow are left out, and there is no
 * chart without arrows or with too many to read.
 */
const chart = (items: Item[]): string[] => {
  const arrows = items.flatMap(({ root, dependencies }) =>
    dependencies.map((dependency) => ({ from: dependency, to: root }))
  )
  if (arrows.length === 0 || arrows.length > MAX_ARROWS) {
    return []
  }
  const changes = new Map(items.map(({ root, changed }) => [root, changed]))
  const roots = [...new Set(arrows.flatMap(({ from, to }) => [from, to]))]
  const nodes = roots.map((root, index) => {
    const count = changes.get(root)?.length ?? 0
    const label =
      count === 0 ? root : `${root}<br>${plural(count, 'file')} changed`
    return `  p${index}["${label}"]`
  })
  const lines = arrows.map(
    ({ from, to }) => `  p${roots.indexOf(from)} --> p${roots.indexOf(to)}`
  )
  return [['```mermaid', 'graph LR', ...nodes, ...lines, '```'].join('\n')]
}

const collapsed = (content: string): string =>
  `<details><summary>Show all</summary>\n\n${content}\n\n</details>`

/** The affected projects and why, folded away when it is all of them */
const describeItems = (plan: Plan, full: boolean): string[] => {
  const items = itemsOf(plan)
  if (items.length === 0) {
    return []
  }
  if (full) {
    // Every file counts as changed, so the reasons say nothing
    return [
      collapsed(
        table(items.map((item) => ({ ...item, changed: [], dependencies: [] })))
      )
    ]
  }
  const globalFiles = globalFilesOf(plan)
  return globalFiles.length > 0
    ? [globalNote(globalFiles), collapsed(table(items))]
    : [...chart(items), table(items)]
}

/**
 * Writes the job summary: what the run compares, in `rangeText`, then each
 * affected project and each folder that is no project but has an entry, with
 * their reasons unless the run is `full`
 */
const writeSummary = async (
  rangeText: string,
  plan: Plan,
  full: boolean
): Promise<void> => {
  const sections = [
    heading(plan),
    `${rangeText}.`,
    ...describeItems(plan, full)
  ]
  await summary.addRaw(`${sections.join('\n\n')}\n`).write()
}

export { writeSummary }
