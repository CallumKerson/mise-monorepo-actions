/**
 * The release/comment action: comments on each pull request a published
 * release includes
 */
import {
  type GitHub,
  commentOnce,
  connect,
  findPreviousTag,
  findRelease,
  includedPullRequests,
  releaseBranch,
  releaseName
} from '../release-pull-requests.js'
import { type Package, findTaggedPackage, readPackages } from '../packages.js'
import { getInput, info, setFailed, setOutput } from '@actions/core'
import { checkMise } from '../../shared/mise.js'
import { readWorkspace } from '../../shared/workspace.js'

/** What commenting did, as the outputs give it */
interface Commented {
  /** Every pull request the release includes */
  pullRequests: number[]
  /** Those this run commented on, as the rest have the comment already */
  commented: number[]
}

/** The hidden marker that shows a pull request has the comment for `tag` */
const marker = (tag: string): string =>
  `<!-- mise-monorepo-actions:released:${tag} -->`

/**
 * Comments on each pull request the release for `tag` includes, one at a
 * time, as GitHub limits how fast content is made
 */
const commentOnPullRequests = async (
  github: GitHub,
  numbers: number[],
  { body, tag }: { body: string; tag: string }
): Promise<number[]> => {
  const commented: number[] = []
  for (const number of numbers) {
    // oxlint-disable-next-line no-await-in-loop
    if (await commentOnce(github, number, { body, marker: marker(tag) })) {
      commented.push(number)
      info(`#${number}: commented`)
    } else {
      info(`#${number}: has the comment already`)
    }
  }
  return commented
}

/** The package the input tag is for, with the packages and the client */
interface Tagged {
  github: GitHub
  packages: Package[]
  pkg: Package
  tag: string
  version: string
}

/** Reads the inputs and finds the package the tag is for */
const readTagged = async (dir: string): Promise<Tagged> => {
  await checkMise(dir)
  const github = connect(getInput('token', { required: true }))
  const tag = getInput('tag', { required: true })
  const packages = readPackages(await readWorkspace(dir), {
    nextVersionTask: getInput('next-version-task', { required: true }),
    prepareReleaseTask: getInput('prepare-release-task', { required: true }),
    repositoryName: github.repository.name
  })
  const tagged = findTaggedPackage(packages, tag)
  if (tagged === null) {
    throw new Error(`Tag ${tag} is no package's release tag`)
  }
  return { github, packages, tag, ...tagged }
}

/** The URL of the published release for `tag`. Fails when there is none. */
const publishedUrl = async (github: GitHub, tag: string): Promise<string> => {
  const release = await findRelease(github, tag)
  if (release === null || release.draft) {
    throw new Error(`Tag ${tag} has no published release to announce`)
  }
  return release.url
}

/**
 * Comments on the pull requests the release for the input tag includes.
 * Comments on none for a package's first release, as that would be every
 * pull request in its history.
 */
const comment = async (dir: string): Promise<Commented> => {
  const { github, packages, pkg, tag, version } = await readTagged(dir)
  const url = await publishedUrl(github, tag)
  const previous = await findPreviousTag(github, pkg, version)
  if (previous === null) {
    info(
      `${tag} is ${pkg.name}'s first release, so no pull requests get a comment`
    )
    return { commented: [], pullRequests: [] }
  }
  const pullRequests = await includedPullRequests(github, pkg, {
    previous,
    releaseBranches: new Set(packages.map(releaseBranch)),
    tag
  })
  info(`${tag} includes ${pullRequests.length} pull requests since ${previous}`)
  const commented = await commentOnPullRequests(github, pullRequests, {
    body: `Released in [${releaseName(pkg, version)}](${url}).`,
    tag
  })
  return { commented, pullRequests }
}

const run = async (): Promise<void> => {
  try {
    const { commented, pullRequests } = await comment(
      process.env.GITHUB_WORKSPACE ?? process.cwd()
    )
    setOutput('pull-requests', pullRequests)
    setOutput('commented', commented)
  } catch (error: unknown) {
    setFailed(error instanceof Error ? error : String(error))
  }
}

export { run }
