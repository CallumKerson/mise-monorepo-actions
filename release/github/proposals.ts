import {
  type BranchHead,
  type GitHub,
  type ProposedRelease,
  type PullRequest,
  SkipReleaseError,
  branchHead,
  defaultBranch,
  notFound,
  releaseBranch,
  releaseTitle,
  statusOf
} from './client.js'
import type { FileChanges } from '../../shared/git.js'
import type { Package } from '../packages.js'
import { createHash } from 'node:crypto'

const unauthorised = 401
const forbidden = 403
const conflict = 409
const unprocessable = 422
const tooManyRequests = 429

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

/** A hint for a known branch refusal, or null for an unexpected error. */
const refusalHint = (status: number, message: string): string | null => {
  if (
    status === forbidden &&
    /resource not accessible|write access.*(?:required|not granted)/iu.test(
      message
    )
  ) {
    return ' (the token may lack contents write permission)'
  }
  const protectedBranch =
    [forbidden, conflict, unprocessable].includes(status) &&
    /protected (?:ref|branch)|repository rule violations|GH006|GH013|cannot force-push/iu.test(
      message
    )
  return protectedBranch ? '' : null
}

/** Classifies errors from a forced ref update, where only known refusals can skip. */
const resetError = (branch: string, error: unknown): Error => {
  const status = statusOf(error)
  const message = error instanceof Error ? error.message : String(error)
  const detail = `GitHub could not reset ${branch}${status === 0 ? '' : ` (HTTP ${status})`}: ${message}`
  if (isRateLimited(status, message, error)) {
    return new Error(`${detail}. Retry after GitHub's API rate limit resets.`, {
      cause: error
    })
  }
  const hint = refusalHint(status, message)
  if (hint !== null) {
    return new SkipReleaseError(
      `GitHub refused to reset ${branch}: ${message}${hint}; the next push retries it`,
      { cause: error }
    )
  }
  const suffix =
    status === unauthorised
      ? '. Check that the release token is valid and has not expired.'
      : ''
  return new Error(detail + suffix, { cause: error })
}

/**
 * Force-moves the existing `branch` to `sha`. Throws a SkipReleaseError when
 * GitHub refuses to move it.
 */
const forceBranch = async (
  { octokit, repository }: GitHub,
  { branch, sha }: BranchHead
): Promise<void> => {
  try {
    await octokit.rest.git.updateRef({
      force: true,
      owner: repository.owner,
      ref: `heads/${branch}`,
      repo: repository.name,
      sha
    })
  } catch (error: unknown) {
    throw resetError(branch, error)
  }
}

/**
 * Points `branch` at `sha`, creating it or force-moving it. Throws a
 * SkipReleaseError when GitHub refuses to move it.
 */
const resetBranch = async (github: GitHub, head: BranchHead): Promise<void> => {
  const repo = { owner: github.repository.owner, repo: github.repository.name }
  try {
    await github.octokit.rest.git.getRef({
      ...repo,
      ref: `heads/${head.branch}`
    })
  } catch (error: unknown) {
    if (statusOf(error) !== notFound) {
      throw error
    }
    await github.octokit.rest.git.createRef({
      ...repo,
      ref: `refs/heads/${head.branch}`,
      sha: head.sha
    })
    return
  }
  await forceBranch(github, head)
}

const commitMutation = `
mutation Commit($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) {
    commit { oid }
  }
}`

/**
 * Commits `changes` on top of `head` through the API, so GitHub signs the
 * commit, and returns the new commit's SHA. Fails if the branch has moved.
 */
const commitChanges = async (
  { octokit, repository }: GitHub,
  head: BranchHead,
  { changes, message }: { changes: FileChanges; message: string }
): Promise<string> => {
  const result = await octokit.graphql<{
    createCommitOnBranch: { commit: { oid: string } }
  }>(commitMutation, {
    input: {
      branch: {
        branchName: head.branch,
        repositoryNameWithOwner: `${repository.owner}/${repository.name}`
      },
      expectedHeadOid: head.sha,
      fileChanges: {
        additions: changes.additions.map((file) => ({
          contents: file.contents.toString('base64'),
          path: file.path
        })),
        deletions: changes.deletions.map((file) => ({ path: file }))
      },
      message: { headline: message }
    }
  })
  return result.createCommitOnBranch.commit.oid
}

/** Git's blob SHA for `contents`, as `git hash-object --no-filters` gives */
const blobSha = (contents: Buffer): string =>
  createHash('sha1')
    .update(`blob ${contents.length}\0`)
    .update(contents)
    .digest('hex')

/**
 * Each file the changes touch, with its blob SHA or `-` when deleted, sorted,
 * so two sets of changes compare as strings
 */
const changeList = (changes: FileChanges): string[] =>
  [
    ...changes.additions.map(
      (file) => `${file.path} ${blobSha(file.contents)}`
    ),
    ...changes.deletions.map((file) => `${file} -`)
  ].toSorted()

/** The most files GitHub's compare API lists; it leaves out any more */
const compareFileLimit = 300

/**
 * The files `head` changes since its merge base with `base`, as a changeList,
 * or null when they may be more than the compare API lists
 */
const changesBetween = async (
  { octokit, repository }: GitHub,
  base: string,
  head: string
): Promise<string[] | null> => {
  const { data } = await octokit.rest.repos.compareCommitsWithBasehead({
    basehead: `${base}...${head}`,
    owner: repository.owner,
    repo: repository.name
  })
  const files = data.files ?? []
  if (files.length >= compareFileLimit) {
    return null
  }
  return files
    .flatMap((file) => [
      ...(file.status === 'renamed' ? [`${file.previous_filename} -`] : []),
      file.status === 'removed'
        ? `${file.filename} -`
        : `${file.filename} ${file.sha}`
    ])
    .toSorted()
}

/**
 * Whether the open release pull request already holds the release: the same
 * title, body and file changes from the default branch
 */
const holdsRelease = async (
  github: GitHub,
  pkg: Package,
  {
    pullRequest,
    release
  }: { pullRequest: PullRequest; release: ProposedRelease }
): Promise<boolean> => {
  if (
    pullRequest.title !== releaseTitle(pkg, release.version) ||
    pullRequest.body !== release.body
  ) {
    return false
  }
  const held = await changesBetween(
    github,
    release.base.sha,
    pullRequest.headSha
  )
  // A list the compare API may have cut short can't show it holds the release
  return (
    held !== null && held.join('\n') === changeList(release.changes).join('\n')
  )
}

/**
 * Commits the release on the exact base used to prepare it. Recheck before
 * writing, then keep that base even if the default branch moves mid-write.
 */
const commitRelease = async (
  github: GitHub,
  pkg: Package,
  release: ProposedRelease
): Promise<{ base: BranchHead; headSha: string; title: string }> => {
  const { base } = release
  const current = await branchHead(github, await defaultBranch(github))
  if (current.branch !== base.branch || current.sha !== base.sha) {
    throw new SkipReleaseError('the default branch changed during preparation')
  }
  const branch = releaseBranch(pkg)
  const title = releaseTitle(pkg, release.version)
  await resetBranch(github, { branch, sha: base.sha })
  const headSha = await commitChanges(
    github,
    { branch, sha: base.sha },
    { changes: release.changes, message: title }
  )
  return { base, headSha, title }
}

/**
 * Opens the package's release pull request: points `release/<name>` at the
 * default branch's head, commits the release's changes on it and opens a
 * pull request into the default branch
 */
const openReleasePullRequest = async (
  github: GitHub,
  pkg: Package,
  release: ProposedRelease
): Promise<PullRequest> => {
  const { base, headSha, title } = await commitRelease(github, pkg, release)
  const { data } = await github.octokit.rest.pulls.create({
    base: base.branch,
    body: release.body,
    head: releaseBranch(pkg),
    owner: github.repository.owner,
    repo: github.repository.name,
    title
  })
  return {
    body: release.body,
    headSha,
    mergeCommitSha: '',
    number: data.number,
    title,
    url: data.html_url
  }
}

/**
 * Updates the open release pull request to hold `release`: resets
 * `release/<name>` to the default branch's head, commits the release's
 * changes again and sets the title and body
 */
const updateReleasePullRequest = async (
  github: GitHub,
  pkg: Package,
  {
    pullRequest,
    release
  }: { pullRequest: PullRequest; release: ProposedRelease }
): Promise<PullRequest> => {
  const { headSha, title } = await commitRelease(github, pkg, release)
  await github.octokit.rest.pulls.update({
    body: release.body,
    owner: github.repository.owner,
    pull_number: pullRequest.number,
    repo: github.repository.name,
    title
  })
  return { ...pullRequest, body: release.body, headSha, title }
}

export { holdsRelease, openReleasePullRequest, updateReleasePullRequest }
