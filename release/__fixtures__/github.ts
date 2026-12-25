/**
 * A fake GitHub API at the HTTP layer: a local HTTP server holding one
 * in-memory repository, with its pull requests, refs, releases and
 * merge-queue state. The action talks to it through its real Octokit client,
 * so tests set up the repository, run the action, and assert on what the
 * repository holds afterwards.
 *
 * Each route answers as GitHub's REST or GraphQL API does, but only with the
 * fields the actions read. Like GitHub, it closes an open pull request when
 * its head branch moves to a commit its base branch already has. Add a route to `routes` (REST) or `operations`
 * (GraphQL, keyed by operation name) when an action needs one; any other
 * request gets a 501 that names it, so a missing route fails loudly.
 */
import {
  type IncomingMessage,
  type ServerResponse,
  createServer
} from 'node:http'
import { onTestFinished, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import { createHash } from 'node:crypto'

interface FakePullRequest {
  number: number
  title: string
  body: string
  /** The head branch, such as `release/web` */
  head: string
  /**
   * Its last commit, which a merged pull request keeps when its branch moves
   * or goes. An open one's is its head branch's.
   */
  headSha: string | null
  /** The base branch, such as `main` */
  base: string
  state: 'open' | 'closed'
  /** When it merged, as an ISO 8601 time, or null when it hasn't */
  mergedAt: string | null
  /** The commit its merge made on the base branch, or null */
  mergeCommitSha: string | null
  /** Whether it is in the base branch's merge queue */
  inMergeQueue: boolean
  /** The merge method auto-merge will use, such as `SQUASH`, or null when off */
  autoMerge: string | null
  /** The bodies of its comments, oldest first */
  comments: string[]
}

interface FakeRelease {
  id: number
  tagName: string
  name: string
  body: string
  draft: boolean
  /** Whether the release is marked as the repository's latest */
  latest: boolean
}

/**
 * A commit made through the REST API, as the changes it makes to its
 * parent. Commits the fake didn't make, such as the default branch's head,
 * have no entry.
 */
interface FakeCommit {
  parent: string
  message: string
  /** Each file added or changed, and its contents as UTF-8 */
  additions: Record<string, string>
  deletions: string[]
  /**
   * Whether GitHub signed it, as it signs every API commit that names no
   * author, committer or signature
   */
  signed: boolean
  /** When it was committed, as an ISO 8601 time; the fake's start if unset */
  committedDate?: string
}

/** A tree made through the API, as changes to the tree it is based on */
interface FakeTree {
  base: string
  additions: Record<string, string>
  deletions: string[]
}

interface FakeRepository {
  owner: string
  name: string
  defaultBranch: string
  /** Simulate a concurrent change after reading the default branch's head */
  afterDefaultBranchRead?: () => void
  /** The token every request must carry */
  token: string
  pullRequests: FakePullRequest[]
  /**
   * Each ref, such as `heads/main` or `tags/web-v1.0.0`, and its commit SHA.
   * The default branch starts at a made-up commit; set it to a fixture's
   * commit when the test needs one.
   */
  refs: Map<string, string>
  /**
   * Annotated tag objects, by SHA, and the commit each tags. A tag ref
   * naming one of these is an annotated tag.
   */
  tagObjects: Map<string, string>
  /** The commits the fake made, by SHA */
  commits: Map<string, FakeCommit>
  /** Blobs made through the API, by SHA, as UTF-8 */
  blobs: Map<string, string>
  /** Trees made through the API, by SHA */
  trees: Map<string, FakeTree>
  releases: FakeRelease[]
  releaseListPages: number[]
  /** Branches, such as `release/web`, that rules stop anyone moving */
  protectedBranches: Set<string>
  /**
   * Whether a ruleset makes pull requests up to date with the default branch
   * before they merge, or null when the plan has no rulesets
   */
  requiresUpToDate: boolean | null
  /** Whether the repository's settings allow auto-merge */
  allowsAutoMerge: boolean
  /** The merge methods the repository's settings allow */
  mergeMethods: Set<'merge' | 'rebase' | 'squash'>
  /** The merge methods the default branch's ruleset allows */
  rulesetMergeMethods: ('merge' | 'rebase' | 'squash')[]
  /** Whether the default branch's ruleset refuses merge commits */
  requiresLinearHistory: boolean
  /** The merge method of the default branch's merge queue, or null for none */
  mergeQueueMethod: string | null
  /** A response injected before a release branch ref update. */
  refUpdateFailure?: {
    status: number
    message: string
    headers?: Record<string, string>
  }
  /** Whether the token lacks contents write permission, so no ref moves */
  readOnly: boolean
}

interface FakeGitHub {
  repository: FakeRepository
  /**
   * Adds a pull request, open unless `mergedAt` or `state` says otherwise.
   * A merged one gets a merge time after every earlier one's, unless given.
   */
  addPullRequest: (
    pullRequest: Partial<FakePullRequest> & { head: string; title: string },
    options?: { merged?: boolean }
  ) => FakePullRequest
  /** Adds a release, a draft unless `draft` is false */
  addRelease: (release: Partial<FakeRelease> & { tagName: string }) => void
  /**
   * Commits `files` on the default branch, a minute after the commit before,
   * and returns its SHA. With `pullRequest`, merges a pull request that
   * introduced it, as a squash merge does.
   */
  commit: (
    files: string[],
    pullRequest?: Partial<FakePullRequest> & { head: string }
  ) => string
  /** Tags the default branch's head as `tag` */
  tag: (tag: string) => void
}

interface Request {
  method: string
  url: URL
  params: Record<string, string>
  body: unknown
}

interface Reply {
  status: number
  json?: unknown
  headers?: Record<string, string>
}

type Handler = (repository: FakeRepository, request: Request) => Reply

/** The REST API's page size, which `per_page` overrides */
const defaultPageSize = 30

/**
 * Replies with one page of `items`, as GitHub paginates: `per_page` and
 * `page` query parameters, and a `Link` header naming the next page
 */
const page = (items: unknown[], { url }: Request): Reply => {
  const size = Number(url.searchParams.get('per_page') ?? defaultPageSize)
  const number = Number(url.searchParams.get('page') ?? 1)
  const start = (number - 1) * size
  if (start + size >= items.length) {
    return { json: items.slice(start), status: 200 }
  }
  const next = new URL(url)
  next.searchParams.set('page', String(number + 1))
  return {
    headers: { link: `<${next.href}>; rel="next"` },
    json: items.slice(start, start + size),
    status: 200
  }
}

/** A JSON error reply, as GitHub's REST API gives */
const failure = (status: number, message: string): Reply => ({
  json: { message },
  status
})

/** Git's blob SHA for `contents`, as `git hash-object` gives */
const blobSha = (contents: string): string => {
  const bytes = Buffer.from(contents)
  return createHash('sha1')
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex')
}

/** The pull request's GraphQL ID */
const nodeId = ({ number }: FakePullRequest): string => `PR_${number}`

const pullRequestJson = (
  repository: FakeRepository,
  pullRequest: FakePullRequest
): object => ({
  base: { ref: pullRequest.base },
  body: pullRequest.body,
  head: {
    label: `${repository.owner}:${pullRequest.head}`,
    ref: pullRequest.head,
    sha:
      pullRequest.headSha ??
      repository.refs.get(`heads/${pullRequest.head}`) ??
      null
  },
  html_url: `https://github.com/${repository.owner}/${repository.name}/pull/${pullRequest.number}`,
  merge_commit_sha: pullRequest.mergeCommitSha,
  merged_at: pullRequest.mergedAt,
  node_id: nodeId(pullRequest),
  number: pullRequest.number,
  state: pullRequest.state,
  title: pullRequest.title
})

const releaseJson = (
  repository: FakeRepository,
  release: FakeRelease
): object => ({
  body: release.body,
  draft: release.draft,
  html_url: `https://github.com/${repository.owner}/${repository.name}/releases/tag/${release.tagName}`,
  id: release.id,
  name: release.name,
  tag_name: release.tagName
})

/** GET /repos/{owner}/{repo}/pulls, newest first, as GitHub sorts by default */
const listPullRequests: Handler = (repository, request) => {
  const { searchParams } = request.url
  const state = searchParams.get('state') ?? 'open'
  const head = searchParams.get('head')
  const base = searchParams.get('base')
  const found = repository.pullRequests
    .filter(
      (pullRequest) =>
        (state === 'all' || pullRequest.state === state) &&
        (head === null || head === `${repository.owner}:${pullRequest.head}`) &&
        (base === null || base === pullRequest.base)
    )
    .toSorted((first, second) => second.number - first.number)
    .map((pullRequest) => pullRequestJson(repository, pullRequest))
  return page(found, request)
}

/**
 * GET /repos/{owner}/{repo}/releases, newest first. Unlike GET
 * /releases/tags/{tag}, it lists drafts too, for a token with push access.
 */
const listReleases: Handler = (repository, request) => {
  repository.releaseListPages.push(
    Number(request.url.searchParams.get('page') ?? '1')
  )
  return page(
    repository.releases
      .toSorted((first, second) => second.id - first.id)
      .map((release) => releaseJson(repository, release)),
    request
  )
}

/**
 * POST /repos/{owner}/{repo}/releases. A release for an existing tag only:
 * the fake doesn't create tags as GitHub does for a new one.
 */
const createRelease: Handler = (repository, { body }) => {
  const {
    body: text = '',
    draft = false,
    name = '',
    tag_name: tagName = ''
  } = body as {
    body?: string
    draft?: boolean
    name?: string
    tag_name?: string
  }
  if (!repository.refs.has(`tags/${tagName}`)) {
    return failure(422, `Validation Failed: tag ${tagName} doesn't exist`)
  }
  const created: FakeRelease = {
    body: text,
    draft,
    id: repository.releases.length + 1,
    latest: false,
    name,
    tagName
  }
  repository.releases.push(created)
  return { json: releaseJson(repository, created), status: 201 }
}

/**
 * PATCH /repos/{owner}/{repo}/releases/{id}: publishes a draft with `draft:
 * false`. `make_latest`, `true` unless given, marks a published release as
 * the repository's only latest one; any value but `true`, `false` or
 * `legacy` fails, as GitHub's does.
 */
const updateRelease: Handler = (repository, { body, params }) => {
  const found = repository.releases.find(
    (release) => release.id === Number(params.id)
  )
  if (found === undefined) {
    return failure(404, 'Not Found')
  }
  const { draft = found.draft, make_latest: makeLatest = 'true' } = body as {
    draft?: boolean
    make_latest?: string
  }
  if (!['true', 'false', 'legacy'].includes(makeLatest)) {
    return failure(
      422,
      `Validation Failed: make_latest ${makeLatest} isn't true, false or legacy`
    )
  }
  found.draft = draft
  if (!draft && makeLatest === 'true') {
    for (const release of repository.releases) {
      release.latest = release === found
    }
  }
  return { json: releaseJson(repository, found), status: 200 }
}

/** POST /repos/{owner}/{repo}/pulls */
const createPullRequest: Handler = (repository, { body }) => {
  const { base, body: text = '', head, title } = body as Record<string, string>
  if (!repository.refs.has(`heads/${head}`)) {
    return failure(422, `Validation Failed: head ${head} doesn't exist`)
  }
  if (
    repository.pullRequests.some(
      (pullRequest) => pullRequest.head === head && pullRequest.state === 'open'
    )
  ) {
    return failure(422, `A pull request already exists for ${head}`)
  }
  const created: FakePullRequest = {
    autoMerge: null,
    base,
    body: text,
    comments: [],
    head,
    headSha: null,
    inMergeQueue: false,
    mergeCommitSha: null,
    mergedAt: null,
    number: repository.pullRequests.length + 1,
    state: 'open',
    title
  }
  repository.pullRequests.push(created)
  return { json: pullRequestJson(repository, created), status: 201 }
}

/** PATCH /repos/{owner}/{repo}/pulls/{number}: its title and body */
const updatePullRequest: Handler = (repository, { body, params }) => {
  const found = repository.pullRequests.find(
    (pullRequest) => pullRequest.number === Number(params.number)
  )
  if (found === undefined) {
    return failure(404, 'Not Found')
  }
  const { body: text, title } = body as { body?: string; title?: string }
  found.title = title ?? found.title
  found.body = text ?? found.body
  return { json: pullRequestJson(repository, found), status: 200 }
}

/** GET /repos/{owner}/{repo} */
const getRepository: Handler = (repository) => ({
  json: {
    default_branch: repository.defaultBranch,
    full_name: `${repository.owner}/${repository.name}`,
    name: repository.name,
    owner: { login: repository.owner }
  },
  status: 200
})

const refJson = (ref: string, sha: string, type: string): object => ({
  object: { sha, type },
  ref: `refs/${ref}`
})

/** GET /repos/{owner}/{repo}/git/ref/{ref}, a tag object's type `tag` */
const getRef: Handler = (repository, { params }) => {
  const sha = repository.refs.get(params.ref ?? '')
  if (params.ref === `heads/${repository.defaultBranch}`) {
    repository.afterDefaultBranchRead?.()
  }
  return sha === undefined
    ? failure(404, 'Not Found')
    : {
        json: refJson(
          params.ref ?? '',
          sha,
          repository.tagObjects.has(sha) ? 'tag' : 'commit'
        ),
        status: 200
      }
}

/** GET /repos/{owner}/{repo}/git/tags/{sha}: an annotated tag object */
const getTag: Handler = (repository, { params }) => {
  const commit = repository.tagObjects.get(params.sha ?? '')
  return commit === undefined
    ? failure(404, 'Not Found')
    : {
        json: { object: { sha: commit, type: 'commit' }, sha: params.sha },
        status: 200
      }
}

/** POST /repos/{owner}/{repo}/git/refs */
const createRef: Handler = (repository, { body }) => {
  const { ref = '', sha = '' } = body as Record<string, string>
  const name = ref.replace(/^refs\//u, '')
  if (repository.refs.has(name)) {
    return failure(422, 'Reference already exists')
  }
  repository.refs.set(name, sha)
  return { json: refJson(name, sha, 'commit'), status: 201 }
}

/** The commit and its ancestors the fake knows, newest first */
const history = (repository: FakeRepository, sha: string): string[] => {
  const commits = [sha]
  let commit = repository.commits.get(sha)
  while (commit !== undefined) {
    commits.push(commit.parent)
    commit = repository.commits.get(commit.parent)
  }
  return commits
}

/**
 * Closes each open pull request from `branch` whose head its base branch
 * already has, as GitHub does when a pull request has no commits left
 */
const closeEmptyPullRequests = (
  repository: FakeRepository,
  branch: string
): void => {
  const head = repository.refs.get(`heads/${branch}`) ?? ''
  for (const pullRequest of repository.pullRequests) {
    const base = repository.refs.get(`heads/${pullRequest.base}`) ?? ''
    if (
      pullRequest.head === branch &&
      pullRequest.state === 'open' &&
      history(repository, base).includes(head)
    ) {
      pullRequest.state = 'closed'
    }
  }
}

/**
 * PATCH /repos/{owner}/{repo}/git/refs/{ref}, forced or not. Refuses a
 * protected branch, and any branch when the token is read-only.
 */
const updateRef: Handler = (repository, { body, params }) => {
  if (repository.refUpdateFailure) {
    const { headers, message, status } = repository.refUpdateFailure
    return { ...failure(status, message), ...(headers && { headers }) }
  }
  const { force = false, sha } = body as { force?: boolean; sha: string }
  const name = params.ref ?? ''
  const current = repository.refs.get(name)
  if (current === undefined) {
    return failure(422, 'Reference does not exist')
  }
  if (repository.readOnly) {
    return failure(403, 'Resource not accessible by integration')
  }
  if (repository.protectedBranches.has(name.replace(/^heads\//u, ''))) {
    return failure(422, 'Cannot update this protected ref.')
  }
  if (!force && repository.commits.get(sha)?.parent !== current) {
    return failure(422, 'Update is not a fast forward')
  }
  repository.refs.set(name, sha)
  closeEmptyPullRequests(repository, name.replace(/^heads\//u, ''))
  return { json: refJson(name, sha, 'commit'), status: 200 }
}

/** The SHA a revision names: a branch, or a commit SHA as it is */
const revisionSha = (repository: FakeRepository, revision: string): string =>
  repository.refs.get(`heads/${revision}`) ?? revision

/**
 * The files `head` changes since its merge base with `base`, each with its
 * contents, or null when it deletes the file
 */
const changesSince = (
  repository: FakeRepository,
  base: string,
  head: string
): Map<string, string | null> => {
  const ancestors = new Set(history(repository, base))
  const own = history(repository, head).filter((sha) => !ancestors.has(sha))
  const files = new Map<string, string | null>()
  for (const sha of own.toReversed()) {
    const commit = repository.commits.get(sha)
    for (const [file, contents] of Object.entries(commit?.additions ?? {})) {
      files.set(file, contents)
    }
    for (const file of commit?.deletions ?? []) {
      files.set(file, null)
    }
  }
  return files
}

/** The most files GitHub's compare API lists */
const compareFileLimit = 300

/**
 * GET /repos/{owner}/{repo}/rules/branches/{branch}: a deletion rule, which
 * has no parameters, and the default branch's required checks, merge methods
 * and linear history
 */
const listBranchRules: Handler = (repository, request) => {
  if (repository.requiresUpToDate === null) {
    return failure(
      403,
      'Upgrade to GitHub Pro or make this repository public to enable this feature.'
    )
  }
  const rules = [
    { type: 'deletion' },
    ...(repository.requiresLinearHistory
      ? [{ type: 'required_linear_history' }]
      : []),
    {
      parameters: { allowed_merge_methods: repository.rulesetMergeMethods },
      type: 'pull_request'
    },
    {
      parameters: {
        required_status_checks: [{ context: 'ci' }],
        strict_required_status_checks_policy: repository.requiresUpToDate
      },
      type: 'required_status_checks'
    }
  ]
  return page(
    request.params.branch === repository.defaultBranch ? rules : [],
    request
  )
}

/**
 * GET /repos/{owner}/{repo}/compare/{base}...{head}: how many commits `head`
 * is behind `base`, and the files it changes since their merge base, as GitHub
 * lists them: at most 300. A file the fake deletes counts as removed, any
 * other as modified.
 */
const compare: Handler = (repository, { params }) => {
  const [base = '', head = ''] = (params.basehead ?? '')
    .split('...')
    .map((revision) => revisionSha(repository, revision))
  const reached = new Set(history(repository, head))
  const behind = history(repository, base).filter((sha) => !reached.has(sha))
  const files = [...changesSince(repository, base, head)].map(
    ([filename, contents]) =>
      contents === null
        ? { filename, sha: '0'.repeat(40), status: 'removed' }
        : { filename, sha: blobSha(contents), status: 'modified' }
  )
  return {
    json: {
      behind_by: behind.length,
      files: files.slice(0, compareFileLimit)
    },
    status: 200
  }
}

/** A made-up SHA for `text`, unique within a run */
const fakeSha = (repository: FakeRepository, text: string): string =>
  createHash('sha1')
    .update(`${repository.commits.size} ${repository.trees.size} ${text}`)
    .digest('hex')

/** The tree SHA of commit `sha`, made up but stable */
const treeOf = (sha: string): string =>
  createHash('sha1').update(`tree of ${sha}`).digest('hex')

/** GET /repos/{owner}/{repo}/git/commits/{sha}: only its message and tree */
const getCommit: Handler = (repository, { params }) => ({
  json: {
    message: repository.commits.get(params.sha ?? '')?.message ?? '',
    sha: params.sha,
    tree: { sha: treeOf(params.sha ?? '') }
  },
  status: 200
})

/** POST /repos/{owner}/{repo}/git/blobs, base64 encoded */
const createBlob: Handler = (repository, { body }) => {
  const { content = '', encoding } = body as Record<string, string>
  if (encoding !== 'base64') {
    return failure(422, 'The fake GitHub only takes base64 blobs')
  }
  const contents = Buffer.from(content, 'base64').toString('utf8')
  const sha = blobSha(contents)
  repository.blobs.set(sha, contents)
  return { json: { sha }, status: 201 }
}

interface TreeEntry {
  path: string
  mode: string
  type: string
  sha: string | null
}

/**
 * POST /repos/{owner}/{repo}/git/trees: regular files added from blobs, or
 * deleted with a null SHA, on top of `base_tree`
 */
const createTree: Handler = (repository, { body }) => {
  const { base_tree: base = '', tree = [] } = body as {
    base_tree?: string
    tree?: TreeEntry[]
  }
  const additions: Record<string, string> = {}
  const deletions: string[] = []
  for (const entry of tree) {
    if (entry.mode !== '100644' || entry.type !== 'blob') {
      return failure(
        422,
        `The fake GitHub only takes regular files: ${entry.path}`
      )
    }
    if (entry.sha === null) {
      deletions.push(entry.path)
    } else {
      const contents = repository.blobs.get(entry.sha)
      if (contents === undefined) {
        return failure(422, `tree.sha ${entry.sha} is not a valid blob`)
      }
      additions[entry.path] = contents
    }
  }
  const sha = fakeSha(repository, JSON.stringify(body))
  repository.trees.set(sha, { additions, base, deletions })
  return { json: { sha }, status: 201 }
}

/**
 * POST /repos/{owner}/{repo}/git/commits: one parent, and a tree made on the
 * parent's tree. Signed unless the request names an author, committer or
 * signature.
 */
const createCommit: Handler = (repository, { body }) => {
  const request = body as Record<string, unknown>
  const {
    message = '',
    parents = [],
    tree: treeSha = ''
  } = request as {
    message?: string
    parents?: string[]
    tree?: string
  }
  const [parent = ''] = parents
  const tree = repository.trees.get(treeSha)
  if (
    parents.length !== 1 ||
    tree === undefined ||
    tree.base !== treeOf(parent)
  ) {
    return failure(
      422,
      'The fake GitHub only takes one parent and a tree made on its tree'
    )
  }
  const sha = fakeSha(repository, JSON.stringify(body))
  repository.commits.set(sha, {
    additions: tree.additions,
    deletions: tree.deletions,
    message,
    parent,
    signed: !['author', 'committer', 'signature'].some((key) => key in request)
  })
  return { json: { sha }, status: 201 }
}

const findPullRequest = (
  repository: FakeRepository,
  number: string | undefined
): FakePullRequest | undefined =>
  repository.pullRequests.find(
    (pullRequest) => pullRequest.number === Number(number)
  )

/** GET /repos/{owner}/{repo}/issues/{number}/comments, paginated */
const listComments: Handler = (repository, request) => {
  const pullRequest = findPullRequest(repository, request.params.number)
  return pullRequest === undefined
    ? failure(404, 'Not Found')
    : page(
        pullRequest.comments.map((body, index) => ({ body, id: index + 1 })),
        request
      )
}

/** POST /repos/{owner}/{repo}/issues/{number}/comments */
const createComment: Handler = (repository, { body, params }) => {
  const pullRequest = findPullRequest(repository, params.number)
  if (pullRequest === undefined) {
    return failure(404, 'Not Found')
  }
  const { body: text } = body as { body: string }
  pullRequest.comments.push(text)
  return { json: { body: text, id: pullRequest.comments.length }, status: 201 }
}

/** The pattern for a REST path under the repository, such as `/pulls` */
const repositoryPath = (rest: string): RegExp =>
  new RegExp(`^/repos/(?<owner>[^/]+)/(?<repo>[^/]+)${rest}$`, 'u')

/** REST routes: method, path pattern with named groups, and handler */
const routes: [string, RegExp, Handler][] = [
  ['GET', repositoryPath(''), getRepository],
  ['GET', repositoryPath('/pulls'), listPullRequests],
  ['POST', repositoryPath('/pulls'), createPullRequest],
  ['PATCH', repositoryPath('/pulls/(?<number>\\d+)'), updatePullRequest],
  ['GET', repositoryPath('/releases'), listReleases],
  ['POST', repositoryPath('/releases'), createRelease],
  ['PATCH', repositoryPath('/releases/(?<id>\\d+)'), updateRelease],
  ['GET', repositoryPath('/git/ref/(?<ref>.+)'), getRef],
  ['POST', repositoryPath('/git/refs'), createRef],
  ['GET', repositoryPath('/git/tags/(?<sha>[0-9a-f]+)'), getTag],
  ['GET', repositoryPath('/git/commits/(?<sha>[0-9a-f]+)'), getCommit],
  ['POST', repositoryPath('/git/blobs'), createBlob],
  ['POST', repositoryPath('/git/trees'), createTree],
  ['POST', repositoryPath('/git/commits'), createCommit],
  ['PATCH', repositoryPath('/git/refs/(?<ref>.+)'), updateRef],
  ['GET', repositoryPath('/compare/(?<basehead>.+)'), compare],
  ['GET', repositoryPath('/rules/branches/(?<branch>.+)'), listBranchRules],
  ['GET', repositoryPath('/issues/(?<number>\\d+)/comments'), listComments],
  ['POST', repositoryPath('/issues/(?<number>\\d+)/comments'), createComment]
]

/** A GraphQL reply with errors, as GitHub gives them: status 200, no data */
const graphqlErrors = (message: string): Reply => ({
  json: { data: null, errors: [{ message, type: 'UNPROCESSABLE' }] },
  status: 200
})

/** The MergeQueue query: whether a pull request is in a merge queue */
const mergeQueue = (
  repository: FakeRepository,
  variables: Record<string, unknown>
): Reply => {
  const found = repository.pullRequests.find(
    (pullRequest) => pullRequest.number === variables.number
  )
  return found === undefined
    ? graphqlErrors(
        `Could not resolve to a PullRequest with the number of ${String(variables.number)}.`
      )
    : {
        json: {
          data: {
            repository: {
              pullRequest: { isInMergeQueue: found.inMergeQueue }
            }
          }
        },
        status: 200
      }
}

/**
 * The MergeSettings query: a pull request's base branch, whether that has a
 * merge queue, and the merge methods the repository's settings allow
 */
const mergeSettings = (
  repository: FakeRepository,
  { id }: Record<string, unknown>
): Reply => {
  const found = repository.pullRequests.find(
    (pullRequest) => nodeId(pullRequest) === id
  )
  const { mergeMethods } = repository
  return {
    json: {
      data: {
        node: {
          baseRefName: found?.base,
          isMergeQueueEnabled: repository.mergeQueueMethod !== null,
          repository: {
            mergeCommitAllowed: mergeMethods.has('merge'),
            rebaseMergeAllowed: mergeMethods.has('rebase'),
            squashMergeAllowed: mergeMethods.has('squash')
          }
        }
      }
    },
    status: 200
  }
}

/**
 * The EnableAutoMerge mutation: turns on auto-merge for a pull request whose
 * head is still `head`, when the repository allows it. A merge queue uses its
 * own method, whatever the request says, and needs no repository setting.
 */
const enableAutoMerge = (
  repository: FakeRepository,
  { head, id, mergeMethod }: Record<string, unknown>
): Reply => {
  const found = repository.pullRequests.find(
    (pullRequest) => nodeId(pullRequest) === id
  )
  if (found === undefined) {
    return graphqlErrors(
      `Could not resolve to a node with the global id of '${String(id)}'`
    )
  }
  if (repository.mergeQueueMethod === null && !repository.allowsAutoMerge) {
    return graphqlErrors(
      'Pull request Auto merge is not allowed for this repository'
    )
  }
  if (head !== repository.refs.get(`heads/${found.head}`)) {
    return graphqlErrors('Head branch was modified. Review and try again.')
  }
  found.autoMerge = repository.mergeQueueMethod ?? String(mergeMethod)
  return {
    json: { data: { enablePullRequestAutoMerge: { clientMutationId: null } } },
    status: 200
  }
}

/** GraphQL's page size, as the actions ask for it */
const graphqlPageSize = 100

/**
 * One GraphQL page of `items` after the cursor `after`, which is the index
 * of the page's first item
 */
const graphqlPage = <Item>(
  items: Item[],
  after: unknown
): { nodes: Item[]; pageInfo: { hasNextPage: boolean; endCursor: string } } => {
  const start = typeof after === 'string' ? Number(after) : 0
  const end = start + graphqlPageSize
  return {
    nodes: items.slice(start, end),
    pageInfo: { endCursor: String(end), hasNextPage: end < items.length }
  }
}

/** The fake's start time, when a commit has no time of its own */
const startTime = '2026-01-01T00:00:00Z'

/** The commit a qualified ref, such as `refs/tags/web-v1.0.0`, names */
const qualifiedSha = (
  repository: FakeRepository,
  ref: unknown
): string | undefined =>
  repository.refs.get(String(ref).replace(/^refs\//u, ''))

/**
 * The ReleaseCommits query: the commits reachable from `tag` but not from
 * `previous`, oldest first, each with the merged pull requests whose merge
 * made it
 */
const releaseCommits = (
  repository: FakeRepository,
  variables: Record<string, unknown>
): Reply => {
  const previous = qualifiedSha(repository, variables.previous)
  const tag = qualifiedSha(repository, variables.tag) ?? ''
  const json = (ref: object | null): Reply => ({
    json: { data: { repository: { ref } } },
    status: 200
  })
  if (previous === undefined) {
    return json(null)
  }
  const ancestors = new Set(history(repository, previous))
  const range = history(repository, tag)
    .filter((sha) => !ancestors.has(sha))
    .toReversed()
    .map((oid) => ({
      associatedPullRequests: {
        nodes: repository.pullRequests
          .filter((pullRequest) => pullRequest.mergeCommitSha === oid)
          .map((pullRequest) => ({
            headRefName: pullRequest.head,
            merged: pullRequest.mergedAt !== null,
            number: pullRequest.number
          }))
      },
      committedDate: repository.commits.get(oid)?.committedDate ?? startTime,
      oid
    }))
  return json({ compare: { commits: graphqlPage(range, variables.after) } })
}

/** Whether the fake's commit `sha` changes a file under `path` */
const touches = (
  repository: FakeRepository,
  sha: string,
  path: string
): boolean => {
  const commit = repository.commits.get(sha)
  return [
    ...Object.keys(commit?.additions ?? {}),
    ...(commit?.deletions ?? [])
  ].some((file) => file === path || file.startsWith(`${path}/`))
}

/**
 * The ReleasePathHistory query: for each `path<n>` variable, the commits from
 * `tag` back to `since` that touch it, newest first, as the field `p<n>`
 */
const releasePathHistory = (
  repository: FakeRepository,
  variables: Record<string, unknown>
): Reply => {
  const since = Date.parse(String(variables.since))
  const commits = history(
    repository,
    qualifiedSha(repository, variables.tag) ?? ''
  ).filter(
    (sha) =>
      Date.parse(repository.commits.get(sha)?.committedDate ?? startTime) >=
      since
  )
  const fields = Object.keys(variables)
    .filter((key) => /^path\d+$/u.test(key))
    .map((key) => {
      const index = key.slice('path'.length)
      const path = String(variables[key])
      const oids = commits
        .filter((sha) => touches(repository, sha, path))
        .map((oid) => ({ oid }))
      return [`p${index}`, graphqlPage(oids, variables[`after${index}`])]
    })
  return {
    json: { data: { repository: { object: Object.fromEntries(fields) } } },
    status: 200
  }
}

/**
 * GraphQL operations, keyed by the operation name in the query, such as
 * `query MergeQueue(...)`. Each gets the variables and returns `data`.
 */
const operations: Record<
  string,
  (repository: FakeRepository, variables: Record<string, unknown>) => Reply
> = {
  EnableAutoMerge: (repository, variables) =>
    enableAutoMerge(repository, variables),
  MergeQueue: (repository, variables) => mergeQueue(repository, variables),
  MergeSettings: (repository, variables) =>
    mergeSettings(repository, variables),
  ReleaseCommits: (repository, variables) =>
    releaseCommits(repository, variables),
  ReleasePathHistory: (repository, variables) =>
    releasePathHistory(repository, variables)
}

const graphql: Handler = (repository, { body }) => {
  const { query, variables = {} } = body as {
    query: string
    variables?: Record<string, unknown>
  }
  const name = /^\s*(?:query|mutation)\s+(?<name>\w+)/u.exec(query)?.groups
    ?.name
  const operation = operations[name ?? '']
  if (operation === undefined) {
    return {
      json: { message: `The fake GitHub has no GraphQL operation ${name}` },
      status: 501
    }
  }
  return operation(repository, variables)
}

const readBody = async (incoming: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = []
  for await (const chunk of incoming) {
    chunks.push(chunk as Buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  return text === '' ? {} : JSON.parse(text)
}

const route = (
  repository: FakeRepository,
  request: Omit<Request, 'params'>
): Reply => {
  if (request.method === 'POST' && request.url.pathname === '/graphql') {
    return graphql(repository, { ...request, params: {} })
  }
  for (const [method, pattern, handler] of routes) {
    const match = pattern.exec(request.url.pathname)
    if (method === request.method && match !== null) {
      const params = Object.fromEntries(
        Object.entries(match.groups ?? {}).map(([key, value]) => [
          key,
          decodeURIComponent(value)
        ])
      )
      if (
        params.owner !== repository.owner ||
        params.repo !== repository.name
      ) {
        return { json: { message: 'Not Found' }, status: 404 }
      }
      return handler(repository, { ...request, params })
    }
  }
  return {
    json: {
      message: `The fake GitHub has no route ${request.method} ${request.url.pathname}`
    },
    status: 501
  }
}

const serve =
  (repository: FakeRepository) =>
  async (
    incoming: IncomingMessage,
    outgoing: ServerResponse
  ): Promise<void> => {
    const url = new URL(
      incoming.url ?? '/',
      `http://${incoming.headers.host ?? 'localhost'}`
    )
    const reply =
      incoming.headers.authorization === `token ${repository.token}`
        ? route(repository, {
            body: await readBody(incoming),
            method: incoming.method ?? 'GET',
            url
          })
        : { json: { message: 'Bad credentials' }, status: 401 }
    outgoing.writeHead(reply.status, {
      'content-type': 'application/json; charset=utf-8',
      ...reply.headers
    })
    outgoing.end(reply.json === undefined ? '' : JSON.stringify(reply.json))
  }

/**
 * Starts a fake GitHub holding the repository `owner/name`, and points the
 * action's environment at it as a runner would: `GITHUB_REPOSITORY`,
 * `GITHUB_API_URL` and `GITHUB_SERVER_URL`. Requests must carry `token`.
 */
const createGitHub = async ({
  name = 'monorepo',
  owner = 'acme',
  token = 'test-token'
}: {
  name?: string
  owner?: string
  token?: string
} = {}): Promise<FakeGitHub> => {
  const repository: FakeRepository = {
    allowsAutoMerge: true,
    blobs: new Map(),
    commits: new Map(),
    defaultBranch: 'main',
    mergeMethods: new Set(['merge', 'rebase', 'squash']),
    mergeQueueMethod: null,
    name,
    owner,
    protectedBranches: new Set(),
    pullRequests: [],
    readOnly: false,
    refs: new Map([['heads/main', 'a'.repeat(40)]]),
    releaseListPages: [],
    releases: [],
    requiresLinearHistory: false,
    requiresUpToDate: false,
    rulesetMergeMethods: ['merge', 'squash', 'rebase'],
    tagObjects: new Map(),
    token,
    trees: new Map()
  }
  const server = createServer((incoming, outgoing) => {
    serve(repository)(incoming, outgoing).catch((error: unknown) => {
      outgoing.writeHead(500)
      outgoing.end(String(error))
    })
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  onTestFinished(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => {
      server.close(resolve)
    })
  })
  const { port } = server.address() as AddressInfo
  vi.stubEnv('GITHUB_REPOSITORY', `${owner}/${name}`)
  vi.stubEnv('GITHUB_API_URL', `http://127.0.0.1:${port}`)
  vi.stubEnv('GITHUB_SERVER_URL', 'https://github.com')

  // Merge times count up from a fixed start, a minute apart
  let clock = Date.parse('2026-01-01T00:00:00Z')
  const nextMergeTime = (): string => {
    clock += 60_000
    return new Date(clock).toISOString()
  }

  const addPullRequest: FakeGitHub['addPullRequest'] = (
    pullRequest,
    { merged = false } = {}
  ) => {
    const mergedAt = pullRequest.mergedAt ?? (merged ? nextMergeTime() : null)
    const added: FakePullRequest = {
      autoMerge: null,
      base: repository.defaultBranch,
      body: '',
      comments: [],
      headSha: mergedAt === null ? null : 'e'.repeat(40),
      inMergeQueue: false,
      mergeCommitSha: mergedAt === null ? null : 'f'.repeat(40),
      number: repository.pullRequests.length + 1,
      state: mergedAt === null ? 'open' : 'closed',
      ...pullRequest,
      mergedAt
    }
    repository.pullRequests.push(added)
    return added
  }

  const addRelease: FakeGitHub['addRelease'] = (release) => {
    repository.releases.push({
      body: '',
      draft: true,
      id: repository.releases.length + 1,
      latest: false,
      name: release.tagName,
      ...release
    })
  }

  const commit: FakeGitHub['commit'] = (files, pullRequest) => {
    const branch = `heads/${repository.defaultBranch}`
    const parent = repository.refs.get(branch) ?? ''
    const sha = fakeSha(repository, `${parent} ${files.join(' ')}`)
    repository.commits.set(sha, {
      additions: Object.fromEntries(files.map((file) => [file, ''])),
      committedDate: nextMergeTime(),
      deletions: [],
      message: pullRequest?.title ?? '',
      parent,
      signed: true
    })
    repository.refs.set(branch, sha)
    if (pullRequest !== undefined) {
      addPullRequest(
        {
          title: `Change ${files.join(', ')}`,
          ...pullRequest,
          mergeCommitSha: sha
        },
        { merged: true }
      )
    }
    return sha
  }

  const tag: FakeGitHub['tag'] = (tagName) => {
    repository.refs.set(
      `tags/${tagName}`,
      repository.refs.get(`heads/${repository.defaultBranch}`) ?? ''
    )
  }

  return { addPullRequest, addRelease, commit, repository, tag }
}

export { createGitHub }
export type {
  FakeCommit,
  FakeGitHub,
  FakePullRequest,
  FakeRelease,
  FakeRepository
}
