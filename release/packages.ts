/**
 * Packages: the projects of a Workspace that are released, with the names,
 * tags and paths their release tasks get
 */
import {
  type Project,
  type Workspace,
  dependenciesOf
} from '../shared/workspace.js'

const pathsFormats = ['space', 'comma', 'newline', 'json'] as const

/** How `RELEASE_PATHS` lists a package's folders */
type PathsFormat = (typeof pathsFormats)[number]

interface Package {
  /** `RELEASE_NAME`: its folder's last segment, or the repository's name */
  name: string
  /** Its folder, relative to the monorepo's root; `.` for the root package */
  root: string
  /** Whether it is the repo's root project, tagged `v<version>` */
  isRoot: boolean
  /**
   * Its folder and those of every project it depends on, directly or not;
   * only `.` for the root package
   */
  paths: string[]
}

interface PackageSettings {
  /** The repository's name, which names the root package */
  repositoryName: string
  /** The task that makes a project a package, `next-version` by default */
  nextVersionTask: string
  /** The task every package must define too, `prepare-release` by default */
  prepareReleaseTask: string
}

/**
 * A regular expression, for git-cliff's `RELEASE_TAG_PATTERN`, that matches
 * the start of the root package's tags
 */
const rootTagPattern = '^v[0-9]'

/** Fails when two packages share a name, as they would share tags */
const checkNames = (packages: Package[]): void => {
  for (const [name, named] of Map.groupBy(packages, (each) => each.name)) {
    if (named.length > 1) {
      throw new Error(
        `Packages ${named.map((each) => each.root).join(' and ')} are both named ${name}, so they would share tags. Rename one of their folders.`
      )
    }
  }
}

/**
 * Fails when a package's name starts like a root tag, `v` and a digit, as
 * its tags would then read as the root package's
 */
const checkNotRootLike = (packages: Package[]): void => {
  for (const pkg of packages) {
    if (!pkg.isRoot && new RegExp(rootTagPattern, 'u').test(pkg.name)) {
      throw new Error(
        `Package ${pkg.root} is named ${pkg.name}, so its tags, such as ${pkg.name}-v1.0.0, would read as the root package's. Rename its folder so its name doesn't start with v and a digit.`
      )
    }
  }
}

/** The package a project is, named and with its paths */
const toPackage = (
  workspace: Workspace,
  project: Project,
  repositoryName: string
): Package => {
  const isRoot = project.root === '.'
  const dependencies = dependenciesOf(workspace, project).map(
    (dependency) => dependency.root
  )
  return {
    isRoot,
    name: isRoot ? repositoryName : (project.root.split('/').at(-1) ?? ''),
    paths: isRoot ? ['.'] : [project.root, ...dependencies],
    root: project.root
  }
}

/** The package's tag for `version`: `<name>-v<version>`, or `v<version>` */
const releaseTag = (pkg: Package, version: string): string =>
  pkg.isRoot ? `v${version}` : `${pkg.name}-v${version}`

/**
 * What Git allows nowhere in a tag, bar whitespace: control characters, the
 * characters `~^:?*[\\`, `..`, `@{`, `//`, a path part that starts with a dot
 * or ends in `.lock`, and a final `/` or `.`
 */
const invalidInTag = /[\p{Cc}~^:?*[\\]|\.\.|@\{|\/\/|\/\.|\.lock(?:\/|$)|[/.]$/u

/**
 * Why `version` can't be a package's version, or null when it can. Its format
 * is up to the package: this checks only what the release pull request's title
 * and the tag need.
 */
const versionProblem = (version: string): string | null => {
  if (/\s/u.test(version)) {
    return 'must be one line with no whitespace'
  }
  if (/^v\d/iu.test(version)) {
    return 'must not start with a v, as the tag and title add it'
  }
  if (!/^\d/u.test(version)) {
    return 'must start with a digit'
  }
  return invalidInTag.test(version) ? 'must make a valid Git tag' : null
}

/**
 * Does `work` for the package, naming the package in any error, so the log
 * says which one to fix
 */
const forPackage = async <Result>(
  pkg: Package,
  work: () => Promise<Result>
): Promise<Result> => {
  try {
    return await work()
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`${pkg.name}: ${message}`, { cause: error })
  }
}

/** A regular expression that matches the start of a package's tags */
const releaseTagPattern = (pkg: Package): string =>
  pkg.isRoot
    ? rootTagPattern
    : `^${pkg.name.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`)}-v[0-9]`

/** Reject a name whose tags would also be selected for another package. */
const checkTagPatterns = (packages: Package[]): void => {
  const tags = packages.map((pkg) => ({ pkg, tag: releaseTag(pkg, '1.0.0') }))
  for (const pkg of packages) {
    const pattern = new RegExp(releaseTagPattern(pkg), 'u')
    const conflict = tags.find(
      (other) => other.pkg !== pkg && pattern.test(other.tag)
    )
    if (conflict) {
      throw new Error(
        `Package ${pkg.root}'s tag pattern matches ${conflict.pkg.root}'s tag ${conflict.tag}. Rename one of their folders.`
      )
    }
  }
}

/**
 * The packages of `workspace`: each project that defines the next-version
 * task, sorted by folder. Fails when two would share a name, when one's
 * name starts like a root tag, when a tag pattern matches another package's
 * tags, or when one lacks the prepare-release task.
 */
const readPackages = (
  workspace: Workspace,
  settings: PackageSettings
): Package[] => {
  const projects = workspace.projects
    .filter((project) => project.tasks.includes(settings.nextVersionTask))
    .toSorted((first, second) => first.root.localeCompare(second.root))
  const packages = projects.map((project) => {
    const pkg = toPackage(workspace, project, settings.repositoryName)
    if (!project.tasks.includes(settings.prepareReleaseTask)) {
      throw new Error(
        `Package ${pkg.name} (${project.root}) defines ${settings.nextVersionTask} but not ${settings.prepareReleaseTask}`
      )
    }
    return pkg
  })
  checkNames(packages)
  checkNotRootLike(packages)
  checkTagPatterns(packages)
  return packages
}

/**
 * The package `tag` belongs to and the version it tags, or null when it is no
 * package's tag
 */
const findTaggedPackage = (
  packages: Package[],
  tag: string
): { pkg: Package; version: string } | null => {
  for (const pkg of packages) {
    const prefix = releaseTag(pkg, '')
    const version = tag.slice(prefix.length)
    if (tag.startsWith(prefix) && versionProblem(version) === null) {
      return { pkg, version }
    }
  }
  return null
}

/**
 * Whether `tag` is a root package's tag, `v<version>`, rather than one of a
 * package with a name such as `v2`
 */
const isRootTag = (tag: string): boolean =>
  tag.startsWith('v') &&
  versionProblem(tag.slice(1)) === null &&
  !/-v\d/u.test(tag)

/** Checks that `format` names a paths format */
const parsePathsFormat = (format: string): PathsFormat => {
  if (!pathsFormats.includes(format as PathsFormat)) {
    throw new Error(
      `paths-format is ${format}, but must be one of ${pathsFormats.join(', ')}`
    )
  }
  return format as PathsFormat
}

/** The package's paths as `RELEASE_PATHS` gives them, in `format` */
const formatPaths = (pkg: Package, format: PathsFormat): string => {
  switch (format) {
    case 'comma': {
      return pkg.paths.join(',')
    }
    case 'newline': {
      return pkg.paths.join('\n')
    }
    case 'json': {
      return JSON.stringify(pkg.paths)
    }
    case 'space': {
      return pkg.paths.join(' ')
    }
    default: {
      const unknown: never = format
      throw new Error(`Unknown paths format ${String(unknown)}`)
    }
  }
}

export {
  findTaggedPackage,
  forPackage,
  formatPaths,
  isRootTag,
  parsePathsFormat,
  readPackages,
  releaseTag,
  releaseTagPattern,
  versionProblem
}
export type { Package, PackageSettings, PathsFormat }
