/**
 * A fake GitHub API at the HTTP layer: a local HTTP server holding one
 * in-memory repository, with its pull requests, refs, releases and
 * merge-queue state. The action talks to it through its real Octokit client,
 * so tests set up the repository, run the action, and assert on what the
 * repository holds afterwards.
 *
 * Each route answers as GitHub's REST or GraphQL API does, but only with the
 * fields the actions read. Add a route to `routes` (REST) or `operations`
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
  /** The base branch, such as `main` */
  base: string
  state: 'open' | 'closed'
  /** When it merged, as an ISO 8601 time, or null when it hasn't */
  mergedAt: string | null
  /** The commit its merge made on the base branch, or null */
  mergeCommitSha: string | null
  /** Whether it is in the base branch's merge queue */
  inMergeQueue: boolean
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
 * A commit made through `createCommitOnBranch`, as the changes it makes to
 * its parent. Commits the fake didn't make, such as the default branch's
 * head, have no entry.
 */
interface FakeCommit {
  parent: string
  message: string
  /** Each file added or changed, and its contents as UTF-8 */
  additions: Record<string, string>
  deletions: string[]
  /** Whether GitHub signed it, as it signs every API commit */
  signed: boolean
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
  releases: FakeRelease[]
  releaseListPages: number[]
  /** Branches, such as `release/web`, that rules stop anyone moving */
  protectedBranches: Set<string>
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

const pullRequestJson = (
  repository: FakeRepository,
  pullRequest: FakePullRequest
): object => ({
  base: { ref: pullRequest.base },
  body: pullRequest.body,
  head: {
    label: `${repository.owner}:${pullRequest.head}`,
    ref: pullRequest.head,
    sha: repository.refs.get(`heads/${pullRequest.head}`) ?? null
  },
  html_url: `https://github.com/${repository.owner}/${repository.name}/pull/${pullRequest.number}`,
  merge_commit_sha: pullRequest.mergeCommitSha,
  merged_at: pullRequest.mergedAt,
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
    base,
    body: text,
    head,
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
  return { json: refJson(name, sha, 'commit'), status: 200 }
}

/** The SHA a revision names: a branch, or a commit SHA as it is */
const revisionSha = (repository: FakeRepository, revision: string): string =>
  repository.refs.get(`heads/${revision}`) ?? revision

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
 * GET /repos/{owner}/{repo}/compare/{base}...{head}: the files `head` changes
 * since its merge base with `base`, as GitHub lists them: at most 300. A file
 * the fake deletes counts as removed, any other as modified.
 */
const compare: Handler = (repository, { params }) => {
  const [base = '', head = ''] = (params.basehead ?? '').split('...')
  const files = [
    ...changesSince(
      repository,
      revisionSha(repository, base),
      revisionSha(repository, head)
    )
  ].map(([filename, contents]) =>
    contents === null
      ? { filename, sha: '0'.repeat(40), status: 'removed' }
      : { filename, sha: blobSha(contents), status: 'modified' }
  )
  return { json: { files: files.slice(0, compareFileLimit) }, status: 200 }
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
  ['PATCH', repositoryPath('/git/refs/(?<ref>.+)'), updateRef],
  ['GET', repositoryPath('/compare/(?<basehead>.+)'), compare]
]

/** A GraphQL reply with errors, as GitHub gives them: status 200, no data */
const graphqlErrors = (message: string): Reply => ({
  json: { data: null, errors: [{ message, type: 'UNPROCESSABLE' }] },
  status: 200
})

interface CommitInput {
  branch: { repositoryNameWithOwner: string; branchName: string }
  expectedHeadOid: string
  message: { headline: string; body?: string }
  fileChanges?: {
    additions?: { path: string; contents: string }[]
    deletions?: { path: string }[]
  }
}

/** The SHA of the fake's next commit, unique within a run */
const nextSha = (repository: FakeRepository, input: CommitInput): string =>
  createHash('sha1')
    .update(`${repository.commits.size} ${JSON.stringify(input)}`)
    .digest('hex')

/**
 * The createCommitOnBranch mutation: appends a signed commit to an existing
 * branch, refusing when the branch's head isn't `expectedHeadOid`
 */
const commitOnBranch = (
  repository: FakeRepository,
  variables: Record<string, unknown>
): Reply => {
  const input = variables.input as CommitInput
  const { branchName, repositoryNameWithOwner } = input.branch
  if (repositoryNameWithOwner !== `${repository.owner}/${repository.name}`) {
    return graphqlErrors(
      `Could not resolve to a Repository ${repositoryNameWithOwner}`
    )
  }
  const head = repository.refs.get(`heads/${branchName}`)
  if (head === undefined) {
    return graphqlErrors(`A ref named "${branchName}" doesn't exist`)
  }
  if (head !== input.expectedHeadOid) {
    return graphqlErrors(
      `Expected branch to point to "${input.expectedHeadOid}" but it did not`
    )
  }
  const { additions = [], deletions = [] } = input.fileChanges ?? {}
  const sha = nextSha(repository, input)
  repository.commits.set(sha, {
    additions: Object.fromEntries(
      additions.map((file) => [
        file.path,
        Buffer.from(file.contents, 'base64').toString('utf8')
      ])
    ),
    deletions: deletions.map((file) => file.path),
    message: [input.message.headline, input.message.body ?? '']
      .filter((part) => part !== '')
      .join('\n\n'),
    parent: head,
    signed: true
  })
  repository.refs.set(`heads/${branchName}`, sha)
  return {
    json: { data: { createCommitOnBranch: { commit: { oid: sha } } } },
    status: 200
  }
}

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
 * GraphQL operations, keyed by the operation name in the query, such as
 * `query MergeQueue(...)`. Each gets the variables and returns `data`.
 */
const operations: Record<
  string,
  (repository: FakeRepository, variables: Record<string, unknown>) => Reply
> = {
  Commit: (repository, variables) => commitOnBranch(repository, variables),
  MergeQueue: (repository, variables) => mergeQueue(repository, variables)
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
    commits: new Map(),
    defaultBranch: 'main',
    name,
    owner,
    protectedBranches: new Set(),
    pullRequests: [],
    readOnly: false,
    refs: new Map([['heads/main', 'a'.repeat(40)]]),
    releaseListPages: [],
    releases: [],
    tagObjects: new Map(),
    token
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
      base: repository.defaultBranch,
      body: '',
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

  return { addPullRequest, addRelease, repository }
}

export { createGitHub }
export type {
  FakeCommit,
  FakeGitHub,
  FakePullRequest,
  FakeRelease,
  FakeRepository
}
