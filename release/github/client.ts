import { type Repository, currentRepository } from '../repository.js'
import type { FileChanges } from '../working-tree.js'
import type { Package } from '../packages.js'
import { getOctokit } from '@actions/github'

/** The status GitHub gives for a missing ref */
const notFound = 404
const forbidden = 403
const tooManyRequests = 429

/** The release branch could not be written and a later push can retry */
class SkipReleaseError extends Error {
  public override name = 'SkipReleaseError'
}

/** The HTTP status of a failed request, or 0 when it got no reply */
const statusOf = (error: unknown): number =>
  (error as { status?: number }).status ?? 0

/** Whether GitHub refused a request for its rate limit */
const isRateLimited = (
  status: number,
  message: string,
  error: unknown
): boolean => {
  const { response } = error as {
    response?: { headers: Record<string, string> }
  }
  const headers = response?.headers ?? {}
  return (
    status === tooManyRequests ||
    (status === forbidden &&
      ('retry-after' in headers ||
        headers['x-ratelimit-remaining'] === '0' ||
        /rate limit|abuse detection/iu.test(message)))
  )
}

/** A client for the run's repository */
interface GitHub {
  octokit: ReturnType<typeof getOctokit>
  repository: Repository
  /** The default branch at the start of release discovery, shared by all packages */
  releaseBase?: Promise<string>
  /** Loaded only if this invocation looks up a release by tag. */
  releaseHistory?: Promise<Map<string, Release>>
}

interface PullRequest {
  number: number
  title: string
  body: string
  url: string
  /** The commit its merge made on the base branch, empty when unmerged */
  mergeCommitSha: string
  /** The head branch's commit, empty when the branch is gone */
  headSha: string
}

/** A pull request the action has just opened */
interface NewPullRequest extends PullRequest {
  /** Its GraphQL ID */
  nodeId: string
}

interface OpenPullRequest extends PullRequest {
  base: string
}

/** A release pull request as `prepare-release` would have it */
interface ProposedRelease {
  /** The default branch and commit the files were prepared against */
  base: BranchHead
  version: string
  /** `prepare-release`'s stdout */
  body: string
  /** The files `prepare-release` changed */
  changes: FileChanges
}

/** A branch and its head commit */
interface BranchHead {
  branch: string
  sha: string
}

interface Release {
  id: number
  tag: string
  draft: boolean
  url: string
}

/** A merged release pull request whose tag has no published release yet */
interface PendingRelease {
  version: string
  tag: string
  pullRequest: PullRequest
}

/**
 * A merged release pull request's release: its version and tag, and the
 * release for the tag, draft or published, or null when there is none yet
 */
interface MergedRelease extends PendingRelease {
  release: Release | null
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

/** The base branch for release pull requests across all packages */
const defaultBranch = async ({
  octokit,
  repository
}: GitHub): Promise<string> => {
  const { data } = await octokit.rest.repos.get({
    owner: repository.owner,
    repo: repository.name
  })
  return data.default_branch
}

/** The base for release discovery, read only when there is a package */
const releaseBase = async (github: GitHub): Promise<string> => {
  github.releaseBase ??= defaultBranch(github)
  return github.releaseBase
}

/** The branch and its head commit */
const branchHead = async (
  github: GitHub,
  branch: string
): Promise<BranchHead> => {
  const { data: ref } = await github.octokit.rest.git.getRef({
    owner: github.repository.owner,
    ref: `heads/${branch}`,
    repo: github.repository.name
  })
  return { branch, sha: ref.object.sha }
}

/** Prepare against the same branch used to find pending releases */
const releaseBaseHead = async (github: GitHub): Promise<BranchHead> =>
  branchHead(github, await releaseBase(github))

export {
  SkipReleaseError,
  branchHead,
  connect,
  defaultBranch,
  forbidden,
  isRateLimited,
  notFound,
  releaseBase,
  releaseBaseHead,
  releaseBranch,
  releaseTitle,
  statusOf
}
export type {
  BranchHead,
  GitHub,
  MergedRelease,
  NewPullRequest,
  OpenPullRequest,
  PendingRelease,
  ProposedRelease,
  PullRequest,
  Release
}
