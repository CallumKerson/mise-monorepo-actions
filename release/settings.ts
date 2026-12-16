/**
 * The inputs every release action that runs a package's tasks shares
 */
import { type PathsFormat, parsePathsFormat } from '../src/packages.js'
import { getInput } from '@actions/core'

interface ReleaseInputs {
  token: string
  nextVersionTask: string
  prepareReleaseTask: string
  pathsFormat: PathsFormat
}

/** Reads the shared release inputs, failing on a bad `paths-format` */
const readReleaseInputs = (): ReleaseInputs => ({
  nextVersionTask: getInput('next-version-task', { required: true }),
  pathsFormat: parsePathsFormat(getInput('paths-format')),
  prepareReleaseTask: getInput('prepare-release-task', { required: true }),
  token: getInput('token', { required: true })
})

export { readReleaseInputs }
export type { ReleaseInputs }
