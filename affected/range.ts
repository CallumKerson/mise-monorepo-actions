/**
 * What a run compares: the base revision the event's changes are measured
 * from, or a full run, and the files the event itself changed
 */
import {
  allFiles,
  filesChangedSince,
  hasCommit,
  mergeBase
} from '../src/git.js'
import { capture } from '../src/exec.js'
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

const pullRequestEvents = new Set(['pull_request', 'pull_request_target'])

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
): Promise<Range> => ({
  base: '',
  changedFiles:
    before !== '' && (await hasCommit(dir, before))
      ? await filesChangedSince(dir, before)
      : await allFiles(dir),
  reason
})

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

/** A run that compares HEAD with the commit the base input names */
const baseInputRun = async (dir: string, revision: string): Promise<Range> => {
  if (!(await hasCommit(dir, revision))) {
    throw new Error(
      `The base input, ${revision}, names no commit in the checkout`
    )
  }
  const base = (
    await capture('git', ['rev-parse', `${revision}^{commit}`], dir)
  ).trim()
  return comparedRun(dir, base, `the base input is ${revision}`)
}

/** The run the triggering event calls for */
const eventRun = async (dir: string): Promise<Range> => {
  const { name, payload } = await readEvent()
  if (pullRequestEvents.has(name)) {
    const target = `origin/${payload.pull_request?.base?.ref ?? ''}`
    const base = await mergeBase(dir, target)
    return base === ''
      ? fullRun(dir, `the pull request has no merge base with ${target}`)
      : comparedRun(dir, base, `the merge base with ${target}`)
  }
  if (name === 'push') {
    return fullRun(dir, 'a push is a full run', payload.before)
  }
  return fullRun(dir, `a ${name || 'run with no'} event is a full run`)
}

/** Works out what the run at `dir` compares, from its inputs and its event */
const chooseRange = async (dir: string, inputs: Inputs): Promise<Range> => {
  if (inputs.full) {
    return fullRun(dir, 'the full input is true')
  }
  if (inputs.base !== '') {
    return baseInputRun(dir, inputs.base)
  }
  return eventRun(dir)
}

export { chooseRange }
export type { Inputs, Range }
