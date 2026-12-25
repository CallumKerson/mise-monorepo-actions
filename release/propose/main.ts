/**
 * The release/propose action: opens or updates one package's release pull
 * request
 */
import {
  type BranchHead,
  type GitHub,
  type MergeMethod,
  type NewPullRequest,
  type OpenPullRequest,
  type ProposedRelease,
  type PullRequest,
  SkipReleaseError,
  connect,
  enableAutoMerge,
  findPendingRelease,
  holdsRelease,
  isInMergeQueue,
  mergeMethods,
  openPullRequest,
  openReleasePullRequest,
  releaseBaseHead,
  updateReleasePullRequest
} from '../release-pull-requests.js'
import { type Package, forPackage, readPackages } from '../packages.js'
import {
  type ReleaseTaskSettings,
  readNextVersion,
  runReleaseTask
} from '../release-tasks.js'
import { getInput, info, setFailed, setOutput, warning } from '@actions/core'
import { isClean, workingTreeChanges } from '../working-tree.js'
import { checkMise } from '../../shared/mise.js'
import { commitOf } from '../../shared/git.js'
import { readReleaseInputs } from '../settings.js'
import { readWorkspace } from '../../shared/workspace.js'

type Operation = 'created' | 'updated' | 'unchanged' | 'skipped'

/** What happened to the package's release pull request */
interface Outcome {
  operation: Operation
  /** Empty when there is nothing to release */
  version: string
  pullRequest: PullRequest | null
}

/** A merge method, or `auto` for the first one allowed */
type AutoMerge = 'auto' | MergeMethod

const autoMerges: AutoMerge[] = ['auto', ...mergeMethods]

/** What proposing a package's release needs */
interface Proposer {
  /** How a new release pull request merges itself, or null to leave it to you */
  autoMerge: AutoMerge | null
  github: GitHub
  settings: ReleaseTaskSettings
  nextVersionTask: string
  prepareReleaseTask: string
}

const nothing: Outcome = {
  operation: 'unchanged',
  pullRequest: null,
  version: ''
}

/** The `auto-merge` input, or null when it is empty. Fails on a bad one. */
const readAutoMerge = (): AutoMerge | null => {
  const input = getInput('auto-merge')
  const method = autoMerges.find((known) => known === input) ?? null
  if (input !== '' && method === null) {
    throw new Error(
      `auto-merge is ${input}, but must be empty or one of ${autoMerges.join(', ')}`
    )
  }
  return method
}

/** The package named `name`. Fails, naming the packages, when there is none */
const findPackage = (packages: Package[], name: string): Package => {
  const found = packages.find((pkg) => pkg.name === name)
  if (!found) {
    throw new Error(
      `There is no package named ${name}; the packages are ${packages.map((pkg) => pkg.name).join(', ') || 'none'}`
    )
  }
  return found
}

/** Protect local edits before each task and keep next-version output out of the release */
const requireCleanCheckout = async ({
  settings,
  nextVersionTask
}: Proposer): Promise<void> => {
  if (!(await isClean(settings.dir))) {
    throw new Error(
      `Run release/propose in a clean checkout. Ensure setup and ${nextVersionTask} leave no staged, unstaged or untracked changes.`
    )
  }
}

/**
 * Runs `prepare-release` for `version`, and returns what it printed and the
 * files it changed
 */
const writeRelease = async (
  { prepareReleaseTask, settings }: Proposer,
  pkg: Package,
  { base, version }: { base: BranchHead; version: string }
): Promise<ProposedRelease> => ({
  base,
  body: await runReleaseTask(pkg, settings, {
    task: prepareReleaseTask,
    version
  }),
  changes: await workingTreeChanges(settings.dir),
  version
})

/** Warns when a release write was skipped. Rethrows any other error. */
const skipWrite = (
  pkg: Package,
  error: unknown,
  outcome: Omit<Outcome, 'operation'>
): Outcome => {
  if (!(error instanceof SkipReleaseError)) {
    throw error
  }
  warning(`${pkg.name}: skipped, as ${error.message}`)
  return { ...outcome, operation: 'skipped' }
}

/**
 * Turns on auto-merge for the new release pull request, if asked to. Only
 * warns when GitHub refuses, as the pull request can still be merged by hand.
 */
const autoMergeRelease = async (
  { autoMerge, github }: Proposer,
  pkg: Package,
  created: NewPullRequest
): Promise<void> => {
  if (autoMerge === null) {
    return
  }
  try {
    const method = await enableAutoMerge(github, created, autoMerge)
    info(
      method === null
        ? `${pkg.name}: pull request #${created.number} joins the merge queue once it is ready`
        : `${pkg.name}: turned on auto-merge for pull request #${created.number}, with the ${method} method`
    )
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error)
    warning(
      `${pkg.name}: could not turn on auto-merge for pull request #${created.number}, so turn it on or merge it by hand: ${reason}`
    )
  }
}

/**
 * Opens the package's release pull request for `release`. Skips it when
 * GitHub refuses to reset a release branch left from an earlier release.
 */
const openRelease = async (
  proposer: Proposer,
  pkg: Package,
  release: ProposedRelease
): Promise<Outcome> => {
  const { version } = release
  try {
    const created = await openReleasePullRequest(proposer.github, pkg, release)
    info(`${pkg.name}: opened pull request #${created.number} for ${version}`)
    await autoMergeRelease(proposer, pkg, created)
    return { operation: 'created', pullRequest: created, version }
  } catch (error: unknown) {
    return skipWrite(pkg, error, { pullRequest: null, version })
  }
}

/**
 * Updates the open release pull request to hold `release`. Skips it when
 * GitHub refuses to reset its branch, so the next push retries it.
 */
const updateRelease = async (
  github: GitHub,
  pkg: Package,
  { open, release }: { open: PullRequest; release: ProposedRelease }
): Promise<Outcome> => {
  const { version } = release
  try {
    const updated = await updateReleasePullRequest(github, pkg, {
      pullRequest: open,
      release
    })
    info(`${pkg.name}: updated pull request #${open.number} for ${version}`)
    return { operation: 'updated', pullRequest: updated, version }
  } catch (error: unknown) {
    return skipWrite(pkg, error, { pullRequest: open, version })
  }
}

/**
 * Updates the open release pull request to hold `release`, unless it already
 * does, has been retargeted to a new default branch or is in a merge queue
 */
const revisitRelease = async (
  github: GitHub,
  pkg: Package,
  { open, release }: { open: OpenPullRequest; release: ProposedRelease }
): Promise<Outcome> => {
  const { version } = release
  const skip = (reason: string): Outcome => {
    warning(`${pkg.name}: skipped, as ${reason}`)
    return { operation: 'skipped', pullRequest: open, version }
  }
  if (open.base !== release.base.branch) {
    return skip('the default branch changed during preparation')
  }
  if (await holdsRelease(github, pkg, { pullRequest: open, release })) {
    info(`${pkg.name}: pull request #${open.number} already holds ${version}`)
    return { operation: 'unchanged', pullRequest: open, version }
  }
  if (await isInMergeQueue(github, open)) {
    return skip(`pull request #${open.number} is in a merge queue`)
  }
  return updateRelease(github, pkg, { open, release })
}

/**
 * Writes the release of `version` and opens its pull request, or revisits
 * the open one. Skips it when the checkout isn't the default branch's head,
 * so stale files never reach the pull request: the run for the newer push
 * proposes the release instead.
 */
const proposeRelease = async (
  proposer: Proposer,
  pkg: Package,
  version: string
): Promise<Outcome> => {
  const { github } = proposer
  const base = await releaseBaseHead(github)
  if ((await commitOf(proposer.settings.dir, 'HEAD')) !== base.sha) {
    warning(
      `${pkg.name}: skipped, as the checkout isn't ${base.branch}'s head, ${base.sha}; the run for that push proposes the release`
    )
    return { operation: 'skipped', pullRequest: null, version }
  }
  await requireCleanCheckout(proposer)
  const release = await writeRelease(proposer, pkg, { base, version })
  const open = await openPullRequest(github, pkg, release.base.branch)
  return open === null
    ? openRelease(proposer, pkg, release)
    : revisitRelease(github, pkg, { open, release })
}

/**
 * Proposes the package's release, unless it has a pending release or its
 * `next-version` prints no version
 */
const proposePackage = async (
  proposer: Proposer,
  pkg: Package
): Promise<Outcome> => {
  const pending = await findPendingRelease(proposer.github, pkg)
  if (pending !== null) {
    info(
      `${pkg.name}: skipped, as ${pending.tag} from pull request #${pending.pullRequest.number} has no published release yet`
    )
    return nothing
  }
  await requireCleanCheckout(proposer)
  const version = await readNextVersion(
    pkg,
    proposer.settings,
    proposer.nextVersionTask
  )
  if (version === '') {
    info(`${pkg.name}: nothing to release`)
    return nothing
  }
  return proposeRelease(proposer, pkg, version)
}

const setOutputs = ({ operation, pullRequest, version }: Outcome): void => {
  setOutput('version', version)
  setOutput('pull-request-number', pullRequest?.number.toString() ?? '')
  setOutput('pull-request-url', pullRequest?.url ?? '')
  setOutput('operation', operation)
}

/** Proposes the release of the input package in the monorepo at `dir` */
const propose = async (dir: string): Promise<void> => {
  await checkMise(dir)
  const inputs = readReleaseInputs()
  const autoMerge = readAutoMerge()
  const name = getInput('package', { required: true })
  const github = connect(inputs.token)
  const packages = readPackages(await readWorkspace(dir), {
    nextVersionTask: inputs.nextVersionTask,
    prepareReleaseTask: inputs.prepareReleaseTask,
    repositoryName: github.repository.name
  })
  const proposer = {
    autoMerge,
    github,
    nextVersionTask: inputs.nextVersionTask,
    prepareReleaseTask: inputs.prepareReleaseTask,
    settings: {
      dir,
      pathsFormat: inputs.pathsFormat,
      repositoryUrl: github.repository.url
    }
  }
  const pkg = findPackage(packages, name)
  setOutputs(await forPackage(pkg, async () => proposePackage(proposer, pkg)))
}

const run = async (): Promise<void> => {
  try {
    await propose(process.env.GITHUB_WORKSPACE ?? process.cwd())
  } catch (error: unknown) {
    setFailed(error instanceof Error ? error : String(error))
  }
}

export { run }
