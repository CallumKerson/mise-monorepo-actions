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

interface FakeRepository {
  owner: string
  name: string
  defaultBranch: string
  /** The token every request must carry */
  token: string
  pullRequests: FakePullRequest[]
  /** Each ref, such as `heads/main` or `tags/web-v1.0.0`, and its commit SHA */
  refs: Map<string, string>
  releases: FakeRelease[]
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

const pullRequestJson = (
  repository: FakeRepository,
  pullRequest: FakePullRequest
): object => ({
  base: { ref: pullRequest.base },
  body: pullRequest.body,
  head: {
    label: `${repository.owner}:${pullRequest.head}`,
    ref: pullRequest.head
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
const listReleases: Handler = (repository, request) =>
  page(
    repository.releases
      .toSorted((first, second) => second.id - first.id)
      .map((release) => releaseJson(repository, release)),
    request
  )

/** REST routes: method, path pattern with named groups, and handler */
const routes: [string, RegExp, Handler][] = [
  [
    'GET',
    /^\/repos\/(?<owner>[^/]+)\/(?<repo>[^/]+)\/pulls$/u,
    listPullRequests
  ],
  ['GET', /^\/repos\/(?<owner>[^/]+)\/(?<repo>[^/]+)\/releases$/u, listReleases]
]

/**
 * GraphQL operations, keyed by the operation name in the query, such as
 * `query MergeQueue(...)`. Each gets the variables and returns `data`.
 */
const operations: Record<
  string,
  (repository: FakeRepository, variables: Record<string, unknown>) => Reply
> = {}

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
      const params = { ...match.groups }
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
    const url = new URL(incoming.url ?? '/', 'http://localhost')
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
    defaultBranch: 'main',
    name,
    owner,
    pullRequests: [],
    refs: new Map(),
    releases: [],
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
export type { FakeGitHub, FakePullRequest, FakeRelease, FakeRepository }
