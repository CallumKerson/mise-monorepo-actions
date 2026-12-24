import {
  type GitHub,
  type MergedRelease,
  type OpenPullRequest,
  type PendingRelease,
  type PullRequest,
  defaultBranch,
  releaseBase,
  releaseBranch,
  releaseTitle
} from './client.js'
import { type Package, releaseTag, versionProblem } from '../packages.js'
import { findRelease } from './releases.js'

/**
 * The version `title` releases the package at, or null when it is no release
 * title of the package's
 */
const releasedVersion = (pkg: Package, title: string): string | null => {
  const prefix = releaseTitle(pkg, '')
  const version = title.slice(prefix.length)
  return title.startsWith(prefix) && versionProblem(version) === null
    ? version
    : null
}

/** The version in a release pull request's title. Fails when there is none. */
const parseReleaseTitle = (pkg: Package, title: string): string => {
  const prefix = releaseTitle(pkg, '')
  if (!title.startsWith(prefix)) {
    throw new Error(
      `The release pull request title "${title}" doesn't read "${releaseTitle(pkg, '<version>')}"`
    )
  }
  const version = title.slice(prefix.length)
  const problem = versionProblem(version)
  if (problem !== null) {
    throw new Error(
      `The release pull request title "${title}" doesn't read "${releaseTitle(pkg, '<version>')}": the version ${problem}`
    )
  }
  return version
}

/**
 * The package's release pull requests merged into the default branch, the
 * latest first
 */
const mergedPullRequests = async (
  github: GitHub,
  pkg: Package
): Promise<PullRequest[]> => {
  const { octokit, repository } = github
  const closed = await octokit.paginate(octokit.rest.pulls.list, {
    base: await releaseBase(github),
    head: `${repository.owner}:${releaseBranch(pkg)}`,
    owner: repository.owner,
    per_page: 100,
    repo: repository.name,
    state: 'closed'
  })
  return closed
    .filter((pullRequest) => pullRequest.merged_at !== null)
    .toSorted((first, second) =>
      (second.merged_at ?? '').localeCompare(first.merged_at ?? '')
    )
    .map((merged) => ({
      body: merged.body ?? '',
      headSha: merged.head.sha ?? '',
      mergeCommitSha: merged.merge_commit_sha ?? '',
      number: merged.number,
      title: merged.title,
      url: merged.html_url
    }))
}

/**
 * The release the package's latest merged release pull request is for, with
 * its release if it has one, or null when no release pull request has merged.
 * Fails when the pull request's title doesn't parse.
 */
const findMergedRelease = async (
  github: GitHub,
  pkg: Package
): Promise<MergedRelease | null> => {
  const pullRequest = (await mergedPullRequests(github, pkg)).at(0) ?? null
  if (pullRequest === null) {
    return null
  }
  const version = parseReleaseTitle(pkg, pullRequest.title)
  const tag = releaseTag(pkg, version)
  return { pullRequest, release: await findRelease(github, tag), tag, version }
}

/**
 * Fails when the merged release pull request's last commit releases another
 * version of the package than its title. Propose moves the branch before it
 * sets the title, so a failure between the two leaves them apart. Any other
 * last commit passes, such as a merge from the default branch.
 */
const checkReleaseCommit = async (
  { octokit, repository }: GitHub,
  pkg: Package,
  { pullRequest, version }: PendingRelease
): Promise<void> => {
  const { data } = await octokit.rest.git.getCommit({
    commit_sha: pullRequest.headSha,
    owner: repository.owner,
    repo: repository.name
  })
  const [subject = ''] = data.message.split('\n')
  const committed = releasedVersion(pkg, subject)
  if (committed !== null && committed !== version) {
    throw new Error(
      `${pkg.name}: release pull request #${pullRequest.number}'s title says ${version}, but its release commit holds ${committed}. Change its title to "${releaseTitle(pkg, committed)}", correct its description, which becomes the release notes, then run this again.`
    )
  }
}

/**
 * The tag of the package's release before its release of `version`: that of
 * the release pull request merged just before the one for `version`, or null
 * when that is its first. Fails when no merged release pull request is for
 * `version`, or when the earlier one's title doesn't parse.
 */
const findPreviousTag = async (
  github: GitHub,
  pkg: Package,
  version: string
): Promise<string | null> => {
  const merged = await mergedPullRequests(github, pkg)
  const index = merged.findIndex(
    (pullRequest) => pullRequest.title === releaseTitle(pkg, version)
  )
  if (index === -1) {
    throw new Error(
      `No merged release pull request is titled "${releaseTitle(pkg, version)}", so the release before ${releaseTag(pkg, version)} is unknown`
    )
  }
  const previous = merged.at(index + 1) ?? null
  return previous === null
    ? null
    : releaseTag(pkg, parseReleaseTitle(pkg, previous.title))
}

/**
 * The package's pending release, or null when it has none. A draft is still
 * pending, so a package has one unpublished release at a time: its next
 * release pull request waits until the draft is published.
 */
const findPendingRelease = async (
  github: GitHub,
  pkg: Package
): Promise<PendingRelease | null> => {
  const merged = await findMergedRelease(github, pkg)
  return merged === null || merged.release?.draft === false
    ? null
    : {
        pullRequest: merged.pullRequest,
        tag: merged.tag,
        version: merged.version
      }
}

/**
 * The package's open release pull request, or null. Resetting its branch
 * would also change any pull request using the same head with another base.
 */
const openPullRequest = async (
  github: GitHub,
  pkg: Package,
  base: string
): Promise<OpenPullRequest | null> => {
  const { octokit, repository } = github
  const branch = releaseBranch(pkg)
  const data = await octokit.paginate(octokit.rest.pulls.list, {
    head: `${repository.owner}:${branch}`,
    owner: repository.owner,
    repo: repository.name,
    state: 'open'
  })
  // A change of default branch may have retargeted the release pull request.
  const expected = data.some((open) => open.base.ref !== base)
    ? await defaultBranch(github)
    : base
  const conflict = data.find((open) => open.base.ref !== expected)
  if (conflict) {
    throw new Error(
      `${branch} is the head of pull request #${conflict.number} into ${conflict.base.ref}, expected ${expected}. Resolve the conflict before preparing this release.`
    )
  }
  return (
    data
      .map((open) => ({
        base: open.base.ref,
        body: open.body ?? '',
        headSha: open.head.sha ?? '',
        mergeCommitSha: '',
        number: open.number,
        title: open.title,
        url: open.html_url
      }))
      .at(0) ?? null
  )
}

const mergeQueueQuery = `
query MergeQueue($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { isInMergeQueue }
  }
}`

/** Whether the pull request is in its base branch's merge queue */
const isInMergeQueue = async (
  { octokit, repository }: GitHub,
  pullRequest: PullRequest
): Promise<boolean> => {
  const result = await octokit.graphql<{
    repository: { pullRequest: { isInMergeQueue: boolean } }
  }>(mergeQueueQuery, {
    name: repository.name,
    number: pullRequest.number,
    owner: repository.owner
  })
  return result.repository.pullRequest.isInMergeQueue
}

export {
  checkReleaseCommit,
  findMergedRelease,
  findPendingRelease,
  findPreviousTag,
  isInMergeQueue,
  openPullRequest
}
