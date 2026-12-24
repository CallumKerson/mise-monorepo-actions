/**
 * Release tasks: runs a package's `next-version` or `prepare-release` task
 * through mise, in the package's folder, with the `RELEASE_*` environment
 */
import {
  type Package,
  type PathsFormat,
  formatPaths,
  releaseTag,
  releaseTagPattern,
  versionProblem
} from './packages.js'
import { capture } from '../shared/exec.js'
import path from 'node:path'

interface ReleaseTaskSettings {
  /** The monorepo's root */
  dir: string
  /** The repository's web page, for `RELEASE_URL` */
  repositoryUrl: string
  pathsFormat: PathsFormat
}

/**
 * The `RELEASE_*` environment for the package's release of `version`. Before
 * the version is known, it has no `RELEASE_VERSION`, `RELEASE_TAG` or
 * `RELEASE_URL`.
 */
const releaseEnvironment = (
  pkg: Package,
  settings: ReleaseTaskSettings,
  version: string
): Record<string, string> => {
  const environment = {
    RELEASE_NAME: pkg.name,
    RELEASE_PATHS: formatPaths(pkg, settings.pathsFormat),
    RELEASE_TAG_PATTERN: releaseTagPattern(pkg)
  }
  if (version === '') {
    return environment
  }
  const tag = releaseTag(pkg, version)
  return {
    ...environment,
    RELEASE_TAG: tag,
    RELEASE_URL: `${settings.repositoryUrl}/releases/tag/${tag}`,
    RELEASE_VERSION: version
  }
}

/**
 * Runs the package's `task` with the `RELEASE_*` environment, adding
 * `RELEASE_VERSION`, `RELEASE_TAG` and `RELEASE_URL` when `version` is given,
 * and returns its trimmed stdout
 */
const runReleaseTask = async (
  pkg: Package,
  settings: ReleaseTaskSettings,
  { task, version = '' }: { task: string; version?: string }
): Promise<string> => {
  const name = `//${pkg.isRoot ? '' : pkg.root}:${task}`
  const stdout = await capture('mise', ['run', name], {
    cwd: path.join(settings.dir, pkg.root),
    env: releaseEnvironment(pkg, settings, version)
  })
  return stdout.trim()
}

/**
 * Runs the package's `task` and returns the version it prints, or an empty
 * string when there is nothing to release. Fails when it prints anything
 * else, before that reaches a tag or a pull request.
 */
const readNextVersion = async (
  pkg: Package,
  settings: ReleaseTaskSettings,
  task: string
): Promise<string> => {
  const version = await runReleaseTask(pkg, settings, { task })
  const problem = version === '' ? null : versionProblem(version)
  if (problem !== null) {
    throw new Error(
      `${pkg.name}: ${task} printed ${JSON.stringify(version)}, but a version ${problem}. Print only the version, and send logs to stderr.`
    )
  }
  return version
}

export { readNextVersion, runReleaseTask }
export type { ReleaseTaskSettings }
