import {
  type GitHub,
  type PendingRelease,
  type Release,
  notFound,
  statusOf
} from './client.js'
import { type Package, isRootTag } from '../packages.js'

/**
 * Index both draft and published releases. GitHub's lookup by tag skips drafts.
 */
const readReleaseHistory = async ({
  octokit,
  repository
}: GitHub): Promise<Map<string, Release>> => {
  const releases = await octokit.paginate(octokit.rest.repos.listReleases, {
    owner: repository.owner,
    per_page: 100,
    repo: repository.name
  })
  const history = new Map<string, Release>()
  for (const release of releases) {
    const tag = release.tag_name
    if (!history.has(tag)) {
      history.set(tag, {
        draft: release.draft,
        id: release.id,
        tag,
        url: release.html_url
      })
    }
  }
  return history
}

/** The release for `tag` from this invocation's release history. */
const findRelease = async (
  github: GitHub,
  tag: string
): Promise<Release | null> => {
  github.releaseHistory ??= readReleaseHistory(github)
  return (await github.releaseHistory).get(tag) ?? null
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
  github: GitHub,
  pkg: Package,
  merged: PendingRelease
): Promise<Release> => {
  const { octokit, repository } = github
  const { data } = await octokit.rest.repos.createRelease({
    body: merged.pullRequest.body,
    draft: true,
    name: releaseName(pkg, merged.version),
    owner: repository.owner,
    repo: repository.name,
    tag_name: merged.tag
  })
  const release = {
    draft: true,
    id: data.id,
    tag: merged.tag,
    url: data.html_url
  }
  const history = await github.releaseHistory
  history?.set(release.tag, release)
  return release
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

export { createTag, draftRelease, findRelease, publishRelease, releaseName }
