/**
 * Release pull requests: everything the release actions know about the
 * GitHub side. It is the only module that talks to the GitHub API.
 */
import { type Package, releaseTag } from './packages.js'
import { type Repository, currentRepository } from './repository.js'
import { getOctokit } from '@actions/github'

/** A client for the run's repository */
interface GitHub {
  octokit: ReturnType<typeof getOctokit>
  repository: Repository
}

interface PullRequest {
  number: number
  title: string
  body: string
  url: string
  /** The commit its merge made on the base branch, empty when unmerged */
  mergeCommitSha: string
}

interface Release {
  id: number
  tag: string
  draft: boolean
  url: string
}

/** A merged release pull request whose tag has no release yet */
interface PendingRelease {
  version: string
  tag: string
  pullRequest: PullRequest
}

/** Connects to the run's repository with `token` */
const connect = (token: string): GitHub => ({
  // The default base URL is read on import, before a test's environment
  octokit: getOctokit(token, {
    baseUrl: process.env.GITHUB_API_URL ?? 'https://api.github.com'
  }),
  repository: currentRepository()
})

/** The package's release branch, `release/<name>` */
const releaseBranch = (pkg: Package): string => `release/${pkg.name}`

/** The title, and commit message, of the package's release of `version` */
const releaseTitle = (pkg: Package, version: string): string =>
  pkg.isRoot
    ? `chore(release): v${version}`
    : `chore(release): ${pkg.name} v${version}`

/** The version in a release pull request's title. Fails when there is none. */
const parseReleaseTitle = (pkg: Package, title: string): string => {
  const prefix = releaseTitle(pkg, '')
  const version = title.startsWith(prefix) ? title.slice(prefix.length) : ''
  if (!/^\d+\.\d+\.\d+\S*$/u.test(version)) {
    throw new Error(
      `The release pull request title "${title}" doesn't read "${releaseTitle(pkg, '<version>')}"`
    )
  }
  return version
}

/** The package's latest merged release pull request, or null */
const latestMergedPullRequest = async (
  { octokit, repository }: GitHub,
  pkg: Package
): Promise<PullRequest | null> => {
  const closed = await octokit.paginate(octokit.rest.pulls.list, {
    head: `${repository.owner}:${releaseBranch(pkg)}`,
    owner: repository.owner,
    per_page: 100,
    repo: repository.name,
    state: 'closed'
  })
  return (
    closed
      .filter((pullRequest) => pullRequest.merged_at !== null)
      .toSorted((first, second) =>
        (second.merged_at ?? '').localeCompare(first.merged_at ?? '')
      )
      .map((latest) => ({
        body: latest.body ?? '',
        mergeCommitSha: latest.merge_commit_sha ?? '',
        number: latest.number,
        title: latest.title,
        url: latest.html_url
      }))
      .at(0) ?? null
  )
}

/**
 * The release for `tag`, draft or published, or null. GitHub's lookup by tag
 * skips drafts, so this searches the list of releases.
 */
const findRelease = async (
  { octokit, repository }: GitHub,
  tag: string
): Promise<Release | null> => {
  const releases = await octokit.paginate(octokit.rest.repos.listReleases, {
    owner: repository.owner,
    per_page: 100,
    repo: repository.name
  })
  return (
    releases
      .filter((release) => release.tag_name === tag)
      .map((release) => ({
        draft: release.draft,
        id: release.id,
        tag,
        url: release.html_url
      }))
      .at(0) ?? null
  )
}

/** The package's pending release, or null when it has none */
const findPendingRelease = async (
  github: GitHub,
  pkg: Package
): Promise<PendingRelease | null> => {
  const pullRequest = await latestMergedPullRequest(github, pkg)
  if (pullRequest === null) {
    return null
  }
  const version = parseReleaseTitle(pkg, pullRequest.title)
  const tag = releaseTag(pkg, version)
  return (await findRelease(github, tag)) === null
    ? { pullRequest, tag, version }
    : null
}

export {
  connect,
  findPendingRelease,
  findRelease,
  latestMergedPullRequest,
  parseReleaseTitle,
  releaseBranch,
  releaseTitle
}
export type { GitHub, PendingRelease, PullRequest, Release }
