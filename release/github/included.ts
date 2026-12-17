/**
 * The pull requests a release includes, found with GitHub's GraphQL API
 * alone: the commits between two tags that touch a package's paths, as
 * `git log <previous>..<tag> -- <paths>` lists them, and the merged pull
 * request that introduced each one
 */
import type { GitHub } from './client.js'
import type { Package } from '../packages.js'

/** The most nodes GitHub's GraphQL API gives in one page */
const pageSize = 100

/** A day, in milliseconds, to allow for skewed commit clocks */
const day = 86_400_000

interface PageInfo {
  hasNextPage: boolean
  endCursor: string | null
}

/** A commit in the range, with the pull requests GitHub links it to */
interface RangeCommit {
  oid: string
  committedDate: string
  associatedPullRequests: {
    nodes: { number: number; merged: boolean; headRefName: string }[]
  }
}

const rangeQuery = `
query ReleaseCommits($owner: String!, $name: String!, $previous: String!, $tag: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: $previous) {
      compare(headRef: $tag) {
        commits(first: ${pageSize}, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes {
            oid
            committedDate
            associatedPullRequests(first: 5) {
              nodes { number merged headRefName }
            }
          }
        }
      }
    }
  }
}`

/** One page of commits in the range */
interface RangePage {
  pageInfo: PageInfo
  nodes: RangeCommit[]
}

/** The page of range commits after `after`. Fails when `previous` is no tag. */
const rangePage = async (
  { octokit, repository }: GitHub,
  {
    after,
    previous,
    tag
  }: { after: string | null; previous: string; tag: string }
): Promise<RangePage> => {
  const result: {
    repository: { ref: { compare: { commits: RangePage } } | null }
  } = await octokit.graphql(rangeQuery, {
    after,
    name: repository.name,
    owner: repository.owner,
    previous: `refs/tags/${previous}`,
    tag: `refs/tags/${tag}`
  })
  const { ref } = result.repository
  if (ref === null) {
    throw new Error(`Tag ${previous}, the release before ${tag}, is missing`)
  }
  return ref.compare.commits
}

/**
 * The commits reachable from `tag` but not from `previous`, as
 * `git rev-list <previous>..<tag>` lists them. Fails when `previous` is no
 * tag.
 */
const rangeCommits = async (
  github: GitHub,
  previous: string,
  tag: string
): Promise<RangeCommit[]> => {
  const commits: RangeCommit[] = []
  let after: string | null = null
  do {
    // Each page needs the cursor from the one before
    // oxlint-disable-next-line no-await-in-loop
    const page: RangePage = await rangePage(github, { after, previous, tag })
    commits.push(...page.nodes)
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null
  } while (after !== null)
  return commits
}

/** A path whose history is still to be read, from `after` */
interface PathPage {
  path: string
  after: string | null
}

/** One page of a path's history */
interface HistoryPage {
  pageInfo: PageInfo
  nodes: { oid: string }[]
}

/**
 * The path history query for `pages`: one `history` field per path, aliased
 * `p<n>`, with its path and cursor in the variables `path<n>` and `after<n>`
 */
const historyQuery = (pages: PathPage[]): string => {
  const variables = pages
    .map((_page, index) => `, $path${index}: String!, $after${index}: String`)
    .join('')
  const fields = pages
    .map(
      (_page, index) =>
        `p${index}: history(path: $path${index}, since: $since, after: $after${index}, first: ${pageSize}) { pageInfo { hasNextPage endCursor } nodes { oid } }`
    )
    .join('\n        ')
  return `
query ReleasePathHistory($owner: String!, $name: String!, $tag: String!, $since: GitTimestamp!${variables}) {
  repository(owner: $owner, name: $name) {
    object(expression: $tag) {
      ... on Commit {
        ${fields}
      }
    }
  }
}`
}

/** The next page of each path in `pages`, in the same order */
const historyPages = async (
  { octokit, repository }: GitHub,
  pages: PathPage[],
  { since, tag }: { since: string; tag: string }
): Promise<HistoryPage[]> => {
  const result: {
    repository: { object: Record<string, HistoryPage> }
  } = await octokit.graphql(historyQuery(pages), {
    name: repository.name,
    owner: repository.owner,
    since,
    tag: `refs/tags/${tag}`,
    ...Object.fromEntries(
      pages.flatMap((page, index) => [
        [`path${index}`, page.path],
        [`after${index}`, page.after]
      ])
    )
  })
  const { object } = result.repository
  return pages.map(
    (_page, index) =>
      object[`p${index}`] ?? {
        nodes: [],
        pageInfo: { endCursor: null, hasNextPage: false }
      }
  )
}

/**
 * The commits from `tag` back to `since` that touch any of `paths`, as
 * `git log --since <since> <tag> -- <paths>` lists them. Reads every path in
 * one query, then again only those with more pages.
 */
const touchingCommits = async (
  github: GitHub,
  { paths, since, tag }: { paths: string[]; since: string; tag: string }
): Promise<Set<string>> => {
  const touched = new Set<string>()
  let pages: PathPage[] = paths.map((path) => ({ after: null, path }))
  while (pages.length > 0) {
    // Each round needs the cursors from the one before
    // oxlint-disable-next-line no-await-in-loop
    const histories = await historyPages(github, pages, { since, tag })
    for (const oid of histories.flatMap((history) => history.nodes)) {
      touched.add(oid.oid)
    }
    pages = pages.flatMap((page, index) => {
      const info = histories[index]?.pageInfo
      return info?.hasNextPage
        ? [{ after: info.endCursor, path: page.path }]
        : []
    })
  }
  return touched
}

/**
 * The time to read path histories from: a day before the oldest commit in
 * the range. No range commit that touches a path is older, so this only stops
 * each walk early.
 */
const historyStart = (commits: RangeCommit[]): string => {
  const oldest = Math.min(
    ...commits.map((commit) => Date.parse(commit.committedDate))
  )
  return new Date(oldest - day).toISOString()
}

/**
 * The numbers of the pull requests the package's release `tag` includes,
 * since its release `previous`: each merged pull request that introduced a
 * commit between the two tags that touches the package's paths, except
 * release pull requests, from `releaseBranches`, in the order they merged
 */
const includedPullRequests = async (
  github: GitHub,
  pkg: Package,
  {
    previous,
    releaseBranches,
    tag
  }: { previous: string; releaseBranches: Set<string>; tag: string }
): Promise<number[]> => {
  const commits = await rangeCommits(github, previous, tag)
  if (commits.length === 0) {
    return []
  }
  // A root package's only path, `.`, is the whole repository
  const touched = pkg.paths.includes('.')
    ? null
    : await touchingCommits(github, {
        paths: pkg.paths,
        since: historyStart(commits),
        tag
      })
  // The range is all on the default branch, as the tag is, so each commit's
  // Merged pull request is the one that introduced it, whatever its base
  const numbers = commits
    .filter((commit) => touched === null || touched.has(commit.oid))
    .flatMap((commit) => commit.associatedPullRequests.nodes)
    .filter(
      (pullRequest) =>
        pullRequest.merged && !releaseBranches.has(pullRequest.headRefName)
    )
    .map((pullRequest) => pullRequest.number)
  return [...new Set(numbers)]
}

export { includedPullRequests }
