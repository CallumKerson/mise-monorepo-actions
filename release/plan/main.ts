/**
 * The release/plan action: lists the packages with something to release
 */
import {
  type GitHub,
  connect,
  findPendingRelease
} from '../release-pull-requests.js'
import { type Package, forPackage, readPackages } from '../packages.js'
import { type ReleaseTaskSettings, readNextVersion } from '../release-tasks.js'
import { info, setFailed, setOutput } from '@actions/core'
import { checkMise } from '../../shared/mise.js'
import { readReleaseInputs } from '../settings.js'
import { readWorkspace } from '../../shared/workspace.js'

interface PlannedRelease {
  package: string
  version: string
  /** The package's folder, `.` for the root package */
  root: string
}

/** What planning one package needs */
interface Planner {
  github: GitHub
  task: string
  settings: ReleaseTaskSettings
}

/**
 * The package's planned release, or none when it has a pending release or
 * its task prints no version
 */
const planPackage = async (
  { github, settings, task }: Planner,
  pkg: Package
): Promise<PlannedRelease[]> => {
  const pending = await findPendingRelease(github, pkg)
  if (pending !== null) {
    info(
      `${pkg.name}: skipped, as ${pending.tag} from pull request #${pending.pullRequest.number} has no published release yet`
    )
    return []
  }
  const version = await readNextVersion(pkg, settings, task)
  if (version === '') {
    info(`${pkg.name}: nothing to release`)
    return []
  }
  info(`${pkg.name}: ${version}`)
  return [{ package: pkg.name, root: pkg.root, version }]
}

/** Plans the releases of the monorepo at `dir` and sets the outputs */
const plan = async (dir: string): Promise<void> => {
  await checkMise(dir)
  const inputs = readReleaseInputs()
  const github = connect(inputs.token)
  const packages = readPackages(await readWorkspace(dir), {
    nextVersionTask: inputs.nextVersionTask,
    prepareReleaseTask: inputs.prepareReleaseTask,
    repositoryName: github.repository.name
  })
  const planner = {
    github,
    settings: {
      dir,
      pathsFormat: inputs.pathsFormat,
      repositoryUrl: github.repository.url
    },
    task: inputs.nextVersionTask
  }
  const planned: PlannedRelease[] = []
  // One package at a time, so their tasks never run at once and the log
  // Reads in folder order. The first failure ends the run with no output.
  for (const pkg of packages) {
    planned.push(
      // oxlint-disable-next-line no-await-in-loop
      ...(await forPackage(pkg, async () => planPackage(planner, pkg)))
    )
  }
  setOutput('releases', planned)
}

const run = async (): Promise<void> => {
  try {
    await plan(process.env.GITHUB_WORKSPACE ?? process.cwd())
  } catch (error: unknown) {
    setFailed(error instanceof Error ? error : String(error))
  }
}

export { run }
