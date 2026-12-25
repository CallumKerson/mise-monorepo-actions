/**
 * The release/reconcile action: reconciles releases with merged release pull
 * requests. It tags and drafts each pending release, and lists them.
 */
import {
  type GitHub,
  type MergedRelease,
  type Release,
  checkReleaseCommit,
  connect,
  createTag,
  draftRelease,
  findMergedRelease
} from '../release-pull-requests.js'
import { type Package, forPackage, readPackages } from '../packages.js'
import { getInput, info, setFailed, setOutput } from '@actions/core'
import { checkMise } from '../../shared/mise.js'
import { readWorkspace } from '../../shared/workspace.js'

/** A draft release, as the `releases` output lists it */
interface DraftedRelease {
  package: string
  version: string
  tag: string
  sha: string
  url: string
  /** The package's folder, `.` for the root package */
  root: string
}

/**
 * Tags the merge commit of the merged release, unless the tag is there. Fails
 * when the tag exists at another commit.
 */
const tagMergeCommit = async (
  github: GitHub,
  merged: MergedRelease
): Promise<void> => {
  const sha = merged.pullRequest.mergeCommitSha
  const tagged = await createTag(github, { sha, tag: merged.tag })
  if (tagged !== sha) {
    throw new Error(
      `Tag ${merged.tag} is at ${tagged}, not at ${sha}, the merge commit of release pull request #${merged.pullRequest.number}. Delete the tag or point it at the merge commit.`
    )
  }
}

/** Drafts the merged release's release */
const draftMerged = async (
  github: GitHub,
  pkg: Package,
  merged: MergedRelease
): Promise<Release> => {
  const release = await draftRelease(github, pkg, merged)
  info(
    `${pkg.name}: drafted ${merged.tag} at ${merged.pullRequest.mergeCommitSha}`
  )
  return release
}

/**
 * The package's draft release, made now or before, or none when its latest
 * release is published or it has never had a release pull request merged.
 * Checks the release commit and tag of a draft made before too.
 */
const draftPackage = async (
  github: GitHub,
  pkg: Package
): Promise<DraftedRelease[]> => {
  const merged = await findMergedRelease(github, pkg)
  if (merged === null || merged.release?.draft === false) {
    return []
  }
  await checkReleaseCommit(github, pkg, merged)
  await tagMergeCommit(github, merged)
  const release = merged.release ?? (await draftMerged(github, pkg, merged))
  return [
    {
      package: pkg.name,
      root: pkg.root,
      sha: merged.pullRequest.mergeCommitSha,
      tag: merged.tag,
      url: release.url,
      version: merged.version
    }
  ]
}

/**
 * Tags and drafts the pending releases of the monorepo at `dir`, and sets
 * the outputs
 */
const reconcile = async (dir: string): Promise<void> => {
  await checkMise(dir)
  const github = connect(getInput('token', { required: true }))
  const packages = readPackages(await readWorkspace(dir), {
    nextVersionTask: getInput('next-version-task', { required: true }),
    prepareReleaseTask: getInput('prepare-release-task', { required: true }),
    repositoryName: github.repository.name
  })
  const drafted: DraftedRelease[] = []
  // One package at a time, so the log reads in folder order. The first failure
  // Ends the run with no output; a rerun finds the drafts already made.
  for (const pkg of packages) {
    drafted.push(
      // oxlint-disable-next-line no-await-in-loop
      ...(await forPackage(pkg, async () => draftPackage(github, pkg)))
    )
  }
  setOutput('releases', drafted)
}

const run = async (): Promise<void> => {
  try {
    await reconcile(process.env.GITHUB_WORKSPACE ?? process.cwd())
  } catch (error: unknown) {
    setFailed(error instanceof Error ? error : String(error))
  }
}

export { run }
