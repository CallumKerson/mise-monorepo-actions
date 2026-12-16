/**
 * What a run compares: the base revision the event's changes are measured
 * from, or a full run, and the files the event itself changed
 */
import { allFiles, filesChangedSince, mergeBase } from './git.js'
import { commitOf } from '../shared/git.js'
import { readFile } from 'node:fs/promises'

interface Range {
  /** The revision `--affected` compares HEAD with; empty on a full run */
  base: string
  /** The event's changes, as paths relative to the monorepo's root */
  changedFiles: string[]
  /** Why the run compares what it does, for the log */
  reason: string
}

interface Inputs {
  /** Whether the caller asked for a full run */
  full: boolean
  /** A revision the caller chose to compare with, or empty */
  base: string
}

/** The parts of a webhook payload the range depends on */
interface Payload {
  before?: string
  pull_request?: { base?: { ref?: string } }
}

/** The triggering event's name and payload, as the runner provides them */
const readEvent = async (): Promise<{ name: string; payload: Payload }> => {
  const name = process.env.GITHUB_EVENT_NAME ?? ''
  const file = process.env.GITHUB_EVENT_PATH ?? ''
  const payload =
    file === '' ? {} : (JSON.parse(await readFile(file, 'utf8')) as Payload)
  return { name, payload }
}

/** A full run, whose event's changes are those since `before`, if known */
const fullRun = async (
  dir: string,
  reason: string,
  before = ''
): Promise<Range> => {
  const since = before === '' ? '' : await commitOf(dir, before)
  return {
    base: '',
    changedFiles:
      since === '' ? await allFiles(dir) : await filesChangedSince(dir, since),
    reason
  }
}

/** A run that compares HEAD with `base` */
const comparedRun = async (
  dir: string,
  base: string,
  reason: string
): Promise<Range> => ({
  base,
  changedFiles: await filesChangedSince(dir, base),
  reason
})

/** The run a pull request calls for: from its merge base with its base branch */
const pullRequestRun = async (
  dir: string,
  payload: Payload
): Promise<Range> => {
  const branch =
    payload.pull_request?.base?.ref ?? process.env.GITHUB_BASE_REF ?? ''
  if (branch === '') {
    return fullRun(dir, 'the pull request names no base branch')
  }
  const target = `origin/${branch}`
  const base = await mergeBase(dir, target)
  return base === ''
    ? fullRun(dir, `the pull request has no merge base with ${target}`)
    : comparedRun(dir, base, `the merge base with ${target}`)
}

/**
 * The run the triggering event calls for. `pull_request_target` runs check
 * out the base branch, not the pull request, so they are full runs.
 */
const eventRun = async (dir: string): Promise<Range> => {
  const { name, payload } = await readEvent()
  if (name === 'pull_request') {
    return pullRequestRun(dir, payload)
  }
  if (name === 'push') {
    return fullRun(dir, 'a push is a full run', payload.before)
  }
  return fullRun(
    dir,
    name === ''
      ? 'a run with no event is a full run'
      : `a ${name} event is a full run`
  )
}

/** The commit the base input names; fails when the checkout has none */
const baseInputCommit = async (
  dir: string,
  revision: string
): Promise<string> => {
  const base = await commitOf(dir, revision)
  if (base === '') {
    throw new Error(
      `The base input, ${revision}, names no commit in the checkout`
    )
  }
  return base
}

/**
 * Works out what the run at `dir` compares, from its inputs and its event.
 * The inputs change only the revision the plan compares with: the changed
 * files are always the event's own.
 */
const chooseRange = async (dir: string, inputs: Inputs): Promise<Range> => {
  if (inputs.full) {
    const { changedFiles } = await eventRun(dir)
    return { base: '', changedFiles, reason: 'the full input is true' }
  }
  if (inputs.base !== '') {
    const base = await baseInputCommit(dir, inputs.base)
    const { changedFiles } = await eventRun(dir)
    return { base, changedFiles, reason: `the base input is ${inputs.base}` }
  }
  return eventRun(dir)
}

export { chooseRange }
export type { Range }
