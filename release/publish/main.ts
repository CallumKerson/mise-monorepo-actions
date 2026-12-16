/**
 * The release/publish action: publishes the draft release for one tag
 */
import {
  type GitHub,
  connect,
  findRelease,
  publishRelease
} from '../../src/release-pull-requests.js'
import { getInput, info, setFailed, setOutput } from '@actions/core'

/** What publishing did, as the `operation` output gives it */
type Operation = 'published' | 'unchanged'

/**
 * Publishes the draft release for `tag`, or leaves it when it is published
 * already. Fails when the tag has no release.
 */
const publishTag = async (github: GitHub, tag: string): Promise<Operation> => {
  const release = await findRelease(github, tag)
  if (release === null) {
    throw new Error(
      `Tag ${tag} has no release to publish. Pass a tag from release/draft's releases output.`
    )
  }
  if (!release.draft) {
    info(`${tag} is published already: ${release.url}`)
    return 'unchanged'
  }
  await publishRelease(github, release)
  info(`Published ${tag}: ${release.url}`)
  return 'published'
}

const run = async (): Promise<void> => {
  try {
    const github = connect(getInput('token', { required: true }))
    const tag = getInput('tag', { required: true })
    setOutput('operation', await publishTag(github, tag))
  } catch (error: unknown) {
    setFailed(error instanceof Error ? error : String(error))
  }
}

export { run }
