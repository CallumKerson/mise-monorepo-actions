/**
 * Release tasks: runs a package's `next-version` or `prepare-release` task
 * through mise, in the package's folder, with the `RELEASE_*` environment
 */
import {
  type Package,
  type PathsFormat,
  formatPaths,
  releaseTag,
  releaseTagPattern
} from './packages.js'
import { capture } from './exec.js'
import path from 'node:path'

interface ReleaseTaskSettings {
  /** The monorepo's root */
  dir: string
  /** The repository's web page, for `RELEASE_URL` */
  repositoryUrl: string
  pathsFormat: PathsFormat
}

/** A package's first version, whose tag `next-version` gets */
const firstVersion = '0.1.0'

/**
 * The `RELEASE_*` environment for the package's release of `version`. Before
 * the version is known, `RELEASE_TAG` and `RELEASE_URL` are for its first
 * version, which a tool such as git-cliff takes as its initial tag.
 */
const releaseEnvironment = (
  pkg: Package,
  settings: ReleaseTaskSettings,
  version: string
): Record<string, string> => {
  const tag = releaseTag(pkg, version === '' ? firstVersion : version)
  return {
    RELEASE_NAME: pkg.name,
    RELEASE_PATHS: formatPaths(pkg, settings.pathsFormat),
    RELEASE_TAG: tag,
    RELEASE_TAG_PATTERN: releaseTagPattern(pkg),
    RELEASE_URL: `${settings.repositoryUrl}/releases/tag/${tag}`,
    ...(version === '' ? {} : { RELEASE_VERSION: version })
  }
}

/**
 * Runs the package's `task` with the `RELEASE_*` environment, adding
 * `RELEASE_VERSION` when `version` is given, and returns its trimmed stdout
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

export { runReleaseTask }
export type { ReleaseTaskSettings }
