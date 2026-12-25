import {
  type BranchHead,
  type GitHub,
  type NewPullRequest,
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
import type { FileChanges } from '../working-tree.js'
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

/** A regular, non-executable file, the only kind a release may write */
const regularFile = '100644' as const

/**
 * Makes a commit of `changes` on top of `parent` through the REST API and
 * returns its SHA. No branch moves. GitHub signs the commit, as the request
 * names no author, committer or signature.
 */
const commitChanges = async (
  { octokit, repository }: GitHub,
  parent: string,
  { changes, message }: { changes: FileChanges; message: string }
): Promise<string> => {
  const repo = { owner: repository.owner, repo: repository.name }
  const { data: parentCommit } = await octokit.rest.git.getCommit({
    ...repo,
    commit_sha: parent
  })
  // One at a time: GitHub rate limits concurrent requests
  const additions = []
  for (const file of changes.additions) {
    // oxlint-disable-next-line no-await-in-loop
    const { data: blob } = await octokit.rest.git.createBlob({
      ...repo,
      content: file.contents.toString('base64'),
      encoding: 'base64'
    })
    additions.push({
      mode: regularFile,
      path: file.path,
      sha: blob.sha,
      type: 'blob' as const
    })
  }
  const deletions = changes.deletions.map((path) => ({
    mode: regularFile,
    path,
    sha: null,
    type: 'blob' as const
  }))
  const { data: tree } = await octokit.rest.git.createTree({
    ...repo,
    base_tree: parentCommit.tree.sha,
    tree: [...additions, ...deletions]
  })
  const { data: commit } = await octokit.rest.git.createCommit({
    ...repo,
    message,
    parents: [parent],
    tree: tree.sha
  })
  return commit.sha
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
 * Whether `head` is behind `base`, and the files it changes since their merge
 * base, as a changeList, or null when they may be more than the compare API
 * lists
 */
const changesBetween = async (
  { octokit, repository }: GitHub,
  base: string,
  head: string
): Promise<{ behind: boolean; held: string[] | null }> => {
  const { data } = await octokit.rest.repos.compareCommitsWithBasehead({
    basehead: `${base}...${head}`,
    owner: repository.owner,
    repo: repository.name
  })
  const behind = data.behind_by > 0
  const files = data.files ?? []
  if (files.length >= compareFileLimit) {
    return { behind, held: null }
  }
  const held = files
    .flatMap((file) => [
      ...(file.status === 'renamed' ? [`${file.previous_filename} -`] : []),
      file.status === 'removed'
        ? `${file.filename} -`
        : `${file.filename} ${file.sha}`
    ])
    .toSorted()
  return { behind, held }
}

/**
 * Whether a ruleset stops pull requests that are behind `branch` from
 * merging. GitHub refuses to list rules on a plan without rulesets.
 */
const requiresUpToDate = async (
  { octokit, repository }: GitHub,
  branch: string
): Promise<boolean> => {
  try {
    const rules = await octokit.paginate(octokit.rest.repos.getBranchRules, {
      branch,
      owner: repository.owner,
      repo: repository.name
    })
    return rules.some(
      (rule) =>
        rule.type === 'required_status_checks' &&
        rule.parameters?.strict_required_status_checks_policy === true
    )
  } catch (error: unknown) {
    const status = statusOf(error)
    const message = error instanceof Error ? error.message : String(error)
    if (
      (status === forbidden || status === notFound) &&
      !isRateLimited(status, message, error)
    ) {
      return false
    }
    throw error
  }
}

/**
 * Whether the open release pull request already holds the release: the same
 * title, body and file changes from the default branch, on its head if a
 * ruleset requires that to merge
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
  const { behind, held } = await changesBetween(
    github,
    release.base.sha,
    pullRequest.headSha
  )
  // A list the compare API may have cut short can't show it holds the release
  if (
    held === null ||
    held.join('\n') !== changeList(release.changes).join('\n')
  ) {
    return false
  }
  return !behind || !(await requiresUpToDate(github, release.base.branch))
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
  const title = releaseTitle(pkg, release.version)
  const headSha = await commitChanges(github, base.sha, {
    changes: release.changes,
    message: title
  })
  /*
   * One move, straight to the release commit: a branch reset to the default
   * branch first would leave the pull request with no commits, and GitHub
   * closes it
   */
  await resetBranch(github, { branch: releaseBranch(pkg), sha: headSha })
  return { base, headSha, title }
}

/**
 * Opens the package's release pull request: commits the release's changes on
 * the default branch's head, points `release/<name>` at that commit and opens
 * a pull request into the default branch
 */
const openReleasePullRequest = async (
  github: GitHub,
  pkg: Package,
  release: ProposedRelease
): Promise<NewPullRequest> => {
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
    nodeId: data.node_id,
    number: data.number,
    title,
    url: data.html_url
  }
}

const enableAutoMergeMutation = `
mutation EnableAutoMerge($id: ID!, $head: GitObjectID!, $mergeMethod: PullRequestMergeMethod!) {
  enablePullRequestAutoMerge(
    input: { pullRequestId: $id, expectedHeadOid: $head, mergeMethod: $mergeMethod }
  ) { clientMutationId }
}`

/**
 * Turns on auto-merge for the pull request with `method`, such as `squash`.
 * Fails when its head has moved, or when the repository doesn't allow
 * auto-merge or has nothing for the pull request to wait for.
 */
const enableAutoMerge = async (
  { octokit }: GitHub,
  pullRequest: NewPullRequest,
  method: string
): Promise<void> => {
  await octokit.graphql(enableAutoMergeMutation, {
    head: pullRequest.headSha,
    id: pullRequest.nodeId,
    mergeMethod: method.toUpperCase()
  })
}

/**
 * Updates the open release pull request to hold `release`: commits the
 * release's changes again on the default branch's head, force-moves
 * `release/<name>` to that commit and sets the title and body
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

export {
  enableAutoMerge,
  holdsRelease,
  openReleasePullRequest,
  updateReleasePullRequest
}
