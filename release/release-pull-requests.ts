/** The release actions' interface to the repository's GitHub state. */
export {
  SkipReleaseError,
  connect,
  releaseBaseHead,
  releaseBranch
} from './github/client.js'
export {
  type MergeMethod,
  enableAutoMerge,
  mergeMethods
} from './github/auto-merge.js'
export { commentOnce } from './github/comments.js'
export { includedPullRequests } from './github/included.js'
export {
  checkReleaseCommit,
  findMergedRelease,
  findPendingRelease,
  findPreviousTag,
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
  publishRelease,
  releaseName
} from './github/releases.js'
export type {
  BranchHead,
  GitHub,
  MergedRelease,
  NewPullRequest,
  OpenPullRequest,
  ProposedRelease,
  PullRequest,
  Release
} from './github/client.js'
