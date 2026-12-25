/**
 * Checks that the examples in the docs work with the releases they pin: each
 * action exists at its commit, takes every input the example passes and gets
 * every input it requires, the task scripts exist at their tag, and every
 * example of a package uses the same release.
 *
 * Renovate updates the pins and merges them once CI passes, so this is what
 * stops a renamed action or input from leaving an example broken.
 */
import { execFile } from 'node:child_process'
import { parse } from 'yaml'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'

interface Step {
  uses: string
  with?: Record<string, unknown> | null
}

interface Action {
  inputs?: Record<string, { default?: unknown; required?: boolean }>
}

const git = promisify(execFile)
const repository = 'CallumKerson/mise-monorepo-actions'

/** Fetches `ref`, a commit SHA or a tag, unless the clone has it */
const fetchRef = async (ref: string): Promise<void> => {
  try {
    await git('git', ['cat-file', '-e', `${ref}^{commit}`])
  } catch {
    const isSha = /^[0-9a-f]{40}$/u.test(ref)
    const source = isSha ? ref : `refs/tags/${ref}:refs/tags/${ref}`
    await git('git', ['fetch', '--quiet', '--depth=1', 'origin', source])
  }
}

/** The file at `path` in `ref`, or null when there is none */
const show = async (ref: string, path: string): Promise<string | null> => {
  try {
    return (await git('git', ['show', `${ref}:${path}`])).stdout
  } catch {
    return null
  }
}

/** Every step or job in `node` that uses one of this repository's actions */
const findSteps = (node: unknown): Step[] => {
  if (typeof node !== 'object' || node === null) {
    return []
  }
  const nested = Object.values(node).flatMap(findSteps)
  return 'uses' in node && String(node.uses).startsWith(`${repository}/`)
    ? [node as Step, ...nested]
    : nested
}

/** What is wrong with one example's step */
const checkStep = async (step: Step): Promise<string[]> => {
  const [action = '', ref = ''] = step.uses.split('@')
  const path = `${action.slice(repository.length + 1)}/action.yml`
  const source = await show(ref, path)
  if (source === null) {
    return [`${step.uses}: ${path} doesn't exist at that commit`]
  }
  const inputs = (parse(source) as Action).inputs ?? {}
  const given = Object.keys(step.with ?? {})
  return [
    ...given
      .filter((name) => !(name in inputs))
      .map((name) => `${step.uses}: has no input ${name}`),
    ...Object.entries(inputs)
      .filter(
        ([name, input]) =>
          input.required === true &&
          !('default' in input) &&
          !given.includes(name)
      )
      .map(([name]) => `${step.uses}: the example needs input ${name}`)
  ]
}

/** What is wrong with one `git::` task URL's file */
const checkTask = async (path: string, ref: string): Promise<string[]> =>
  (await show(ref, path)) === null ? [`${path} doesn't exist at ${ref}`] : []

const { stdout: files } = await git('git', [
  'ls-files',
  'README.md',
  'docs/*.md'
])
const contents = await Promise.all(
  files
    .trim()
    .split('\n')
    .map(async (file) => readFile(file, 'utf8'))
)
const docs = contents.join('\n')
const steps = [...docs.matchAll(/^```yaml\n(?<yaml>.*?)^```$/gmsu)].flatMap(
  (block) => findSteps(parse(block.groups?.yaml ?? ''))
)
const tasks = [
  ...docs.matchAll(
    /mise-monorepo-actions\.git\/\/(?<path>[^?\s]+)\?ref=(?<ref>[^"\s]+)/gu
  )
]

const refs = new Set([
  ...steps.map((step) => step.uses.split('@').at(1) ?? ''),
  ...tasks.map(({ groups }) => groups?.ref ?? '')
])
// One at a time: a fetch locks a shallow clone
for (const ref of refs) {
  // oxlint-disable-next-line no-await-in-loop
  await fetchRef(ref)
}

const problems = [
  ...(await Promise.all(steps.map(checkStep))).flat(),
  ...(
    await Promise.all(
      tasks.map(async ({ groups }) =>
        checkTask(groups?.path ?? '', groups?.ref ?? '')
      )
    )
  ).flat()
]

// A pin the parser missed, such as one in a block that isn't YAML
const pins = docs.split(`uses: ${repository}/`).length - 1
if (steps.length !== pins) {
  problems.push(
    `read ${steps.length} of the ${pins} examples that use an action`
  )
}

for (const name of ['affected', 'release']) {
  const versions = new Set(
    docs.match(new RegExp(`\\b${name}-v\\d+\\.\\d+\\.\\d+`, 'gu'))
  )
  if (versions.size > 1) {
    problems.push(`the examples mix releases: ${[...versions].join(', ')}`)
  }
}

if (problems.length > 0) {
  process.stderr.write(`README.md and docs/:\n  ${problems.join('\n  ')}\n`)
  process.exitCode = 1
}
