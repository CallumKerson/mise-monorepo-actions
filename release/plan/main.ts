/**
 * The release/plan action: lists the packages with something to release
 */
import {
  type GitHub,
  connect,
  findPendingRelease
} from '../../src/release-pull-requests.js'
import { type Package, readPackages } from '../../src/packages.js'
import {
  type ReleaseTaskSettings,
  runReleaseTask
} from '../../src/release-tasks.js'
import { info, setFailed, setOutput } from '@actions/core'
import { checkMise } from '../../src/mise.js'
import { readReleaseInputs } from '../settings.js'
import { readWorkspace } from '../../src/workspace.js'

interface PlannedRelease {
  package: string
  version: string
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
      `${pkg.name}: skipped, as ${pending.tag} from pull request #${pending.pullRequest.number} has no release yet`
    )
    return []
  }
  const version = await runReleaseTask(pkg, settings, { task })
  if (version === '') {
    info(`${pkg.name}: nothing to release`)
    return []
  }
  info(`${pkg.name}: ${version}`)
  return [{ package: pkg.name, version }]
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
  // Reads in folder order
  for (const pkg of packages) {
    // oxlint-disable-next-line no-await-in-loop
    planned.push(...(await planPackage(planner, pkg)))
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
