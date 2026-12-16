/**
 * Release pull requests: everything the release actions know about the
 * GitHub side, from the release pull requests to tagging, drafting and
 * publishing releases. It is the only module that talks to the GitHub API.
 */
import { type Package, isRootTag, releaseTag } from './packages.js'
import { type Repository, currentRepository } from './repository.js'
import type { FileChanges } from './git.js'
import { createHash } from 'node:crypto'
import { getOctokit } from '@actions/github'

/** HTTP statuses from 400 up to 500 are client errors */
const firstClientError = 400
const firstServerError = 500

/** The status GitHub gives for a missing ref */
const notFound = 404

/** The status GitHub gives when the token lacks a permission */
const forbidden = 403

/** The release branch could not be written and a later push can retry */
class SkipReleaseError extends Error {
  public override name = 'SkipReleaseError'
}

/** The HTTP status of a failed request, or 0 when it got no reply */
const statusOf = (error: unknown): number =>
  (error as { status?: number }).status ?? 0

/** A client for the run's repository */
interface GitHub {
  octokit: ReturnType<typeof getOctokit>
  repository: Repository
  /** The default branch at the start of release discovery, shared by all packages */
  releaseBase?: Promise<string>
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

/** A merged release pull request whose tag has no release yet */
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
    const status = statusOf(error)
    // A 4xx is GitHub refusing the move, not failing to answer
    if (status >= firstClientError && status < firstServerError) {
      const { message } = error as Error
      const hint =
        status === forbidden
          ? ' (the token may lack contents write permission)'
          : ''
      throw new SkipReleaseError(
        `GitHub refused to reset ${branch}: ${message}${hint}; the next push retries it`,
        { cause: error }
      )
    }
    throw error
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

/**
 * The title of the package's release of `version`: `v<version>` for the root
 * package, else `<name> v<version>`
 */
const releaseName = (pkg: Package, version: string): string =>
  pkg.isRoot ? `v${version}` : `${pkg.name} v${version}`

/**
 * The commit the tag `tag` names, lightweight or annotated, or `null` when
 * there is no such tag
 */
const taggedCommit = async (
  { octokit, repository }: GitHub,
  tag: string
): Promise<string | null> => {
  const repo = { owner: repository.owner, repo: repository.name }
  const ref = await octokit.rest.git
    .getRef({ ...repo, ref: `tags/${tag}` })
    .catch((error: unknown) => {
      if (statusOf(error) === notFound) {
        return null
      }
      throw error
    })
  if (ref === null) {
    return null
  }
  const { object } = ref.data
  if (object.type !== 'tag') {
    return object.sha
  }
  // An annotated tag's ref names the tag object, which names the commit
  const { data } = await octokit.rest.git.getTag({
    ...repo,
    tag_sha: object.sha
  })
  return data.object.sha
}

/**
 * Creates the tag `tag` at `sha`, unless it exists. Returns the commit the tag
 * names, which for an existing tag may be another.
 */
const createTag = async (
  github: GitHub,
  { sha, tag }: { sha: string; tag: string }
): Promise<string> => {
  const tagged = await taggedCommit(github, tag)
  if (tagged !== null) {
    return tagged
  }
  await github.octokit.rest.git.createRef({
    owner: github.repository.owner,
    ref: `refs/tags/${tag}`,
    repo: github.repository.name,
    sha
  })
  return sha
}

/**
 * Drafts the package's release of the merged release: titled `v<version>`
 * for the root package, else `<name> v<version>`, with the release pull
 * request's body as its notes
 */
const draftRelease = async (
  { octokit, repository }: GitHub,
  pkg: Package,
  merged: PendingRelease
): Promise<Release> => {
  const { data } = await octokit.rest.repos.createRelease({
    body: merged.pullRequest.body,
    draft: true,
    name: releaseName(pkg, merged.version),
    owner: repository.owner,
    repo: repository.name,
    tag_name: merged.tag
  })
  return { draft: true, id: data.id, tag: merged.tag, url: data.html_url }
}

/**
 * Publishes the draft `release`, marking it latest only when it is the root
 * package's, so a package's release never takes the repository's latest
 */
const publishRelease = async (
  { octokit, repository }: GitHub,
  release: Release
): Promise<void> => {
  await octokit.rest.repos.updateRelease({
    draft: false,
    make_latest: isRootTag(release.tag) ? 'true' : 'false',
    owner: repository.owner,
    release_id: release.id,
    repo: repository.name
  })
}

export {
  SkipReleaseError,
  commitChanges,
  connect,
  createTag,
  draftRelease,
  findMergedRelease,
  findPendingRelease,
  findRelease,
  holdsRelease,
  isInMergeQueue,
  latestMergedPullRequest,
  openPullRequest,
  openReleasePullRequest,
  parseReleaseTitle,
  publishRelease,
  releaseBaseHead,
  releaseBranch,
  releaseTitle,
  resetBranch,
  updateReleasePullRequest
}
export type {
  BranchHead,
  GitHub,
  MergedRelease,
  OpenPullRequest,
  PendingRelease,
  ProposedRelease,
  PullRequest,
  Release
}
