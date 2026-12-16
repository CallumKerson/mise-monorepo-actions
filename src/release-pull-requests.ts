/** The release actions' interface to the repository's GitHub state. */
export { SkipReleaseError, connect, releaseBaseHead } from './github/client.js'
export {
  findMergedRelease,
  findPendingRelease,
  isInMergeQueue,
  openPullRequest
} from './github/pull-requests.js'
export {
  holdsRelease,
  openReleasePullRequest,
  updateReleasePullRequest
} from './github/proposals.js'
export {
  createTag,
  draftRelease,
  findRelease,
  publishRelease
} from './github/releases.js'
export type {
  BranchHead,
  GitHub,
  MergedRelease,
  OpenPullRequest,
  ProposedRelease,
  PullRequest,
  Release
} from './github/client.js'
