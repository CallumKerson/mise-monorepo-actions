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
import { type Package, releaseTag } from '../packages.js'
import { findRelease } from './releases.js'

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

/** The package's latest release pull request merged into the default branch */
const latestMergedPullRequest = async (
  github: GitHub,
  pkg: Package
): Promise<PullRequest | null> => {
  const { octokit, repository } = github
  const closed = await octokit.paginate(octokit.rest.pulls.list, {
    base: await releaseBase(github),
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
        headSha: latest.head.sha ?? '',
        mergeCommitSha: latest.merge_commit_sha ?? '',
        number: latest.number,
        title: latest.title,
        url: latest.html_url
      }))
      .at(0) ?? null
  )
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
  const pullRequest = await latestMergedPullRequest(github, pkg)
  if (pullRequest === null) {
    return null
  }
  const version = parseReleaseTitle(pkg, pullRequest.title)
  const tag = releaseTag(pkg, version)
  return { pullRequest, release: await findRelease(github, tag), tag, version }
}

/** The package's pending release, or null when it has none */
const findPendingRelease = async (
  github: GitHub,
  pkg: Package
): Promise<PendingRelease | null> => {
  const merged = await findMergedRelease(github, pkg)
  return merged === null || merged.release !== null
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
  findMergedRelease,
  findPendingRelease,
  isInMergeQueue,
  openPullRequest
}
