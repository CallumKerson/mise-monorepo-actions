import type { GitHub, NewPullRequest } from './client.js'
import { branchRules } from './rules.js'

/** The merge methods, in the order `auto` tries them */
const mergeMethods = ['merge', 'squash', 'rebase'] as const

type MergeMethod = (typeof mergeMethods)[number]

/** How a pull request can merge into its base branch */
interface MergeSettings {
  base: string
  /** Whether the base branch has a merge queue, which has a method of its own */
  hasMergeQueue: boolean
  /** The methods the repository's settings allow */
  allowed: MergeMethod[]
}

const mergeSettingsQuery = `
query MergeSettings($id: ID!) {
  node(id: $id) {
    ... on PullRequest {
      baseRefName
      isMergeQueueEnabled
      repository { mergeCommitAllowed rebaseMergeAllowed squashMergeAllowed }
    }
  }
}`

const readMergeSettings = async (
  { octokit }: GitHub,
  pullRequest: NewPullRequest
): Promise<MergeSettings> => {
  const { node } = await octokit.graphql<{
    node: {
      baseRefName: string
      isMergeQueueEnabled: boolean
      repository: {
        mergeCommitAllowed: boolean
        rebaseMergeAllowed: boolean
        squashMergeAllowed: boolean
      }
    }
  }>(mergeSettingsQuery, { id: pullRequest.nodeId })
  const allows = {
    merge: node.repository.mergeCommitAllowed,
    rebase: node.repository.rebaseMergeAllowed,
    squash: node.repository.squashMergeAllowed
  }
  return {
    allowed: mergeMethods.filter((method) => allows[method]),
    base: node.baseRefName,
    hasMergeQueue: node.isMergeQueueEnabled
  }
}

/** The first method that the repository's settings and every ruleset allow */
const firstAllowedMethod = async (
  github: GitHub,
  { allowed, base }: MergeSettings
): Promise<MergeMethod> => {
  const rules = await branchRules(github, base)
  const found = allowed.find((method) =>
    rules.every((rule) => {
      if (rule.type === 'required_linear_history') {
        return method !== 'merge'
      }
      return (
        rule.type !== 'pull_request' ||
        (rule.parameters?.allowed_merge_methods?.includes(method) ?? true)
      )
    })
  )
  if (!found) {
    throw new Error(
      `the repository's settings and ${base}'s rulesets allow no merge method in common`
    )
  }
  return found
}

/** The method to ask for, or null to leave it to the merge queue */
const chooseMethod = async (
  github: GitHub,
  settings: MergeSettings,
  wanted: MergeMethod | 'auto'
): Promise<MergeMethod | null> => {
  if (settings.hasMergeQueue) {
    return null
  }
  return wanted === 'auto' ? firstAllowedMethod(github, settings) : wanted
}

const enableAutoMergeMutation = `
mutation EnableAutoMerge($id: ID!, $head: GitObjectID!, $mergeMethod: PullRequestMergeMethod) {
  enablePullRequestAutoMerge(
    input: { pullRequestId: $id, expectedHeadOid: $head, mergeMethod: $mergeMethod }
  ) { clientMutationId }
}`

/**
 * Turns on auto-merge for the pull request with `wanted`, or for `auto` the
 * first method allowed, and returns the method. Returns null when the base
 * branch has a merge queue: the pull request joins it when ready, and the
 * queue's settings choose the method. Fails when the pull request's head has
 * moved, or when, without a queue, the repository doesn't allow auto-merge or
 * has nothing for the pull request to wait for.
 */
const enableAutoMerge = async (
  github: GitHub,
  pullRequest: NewPullRequest,
  wanted: MergeMethod | 'auto'
): Promise<MergeMethod | null> => {
  const settings = await readMergeSettings(github, pullRequest)
  const method = await chooseMethod(github, settings, wanted)
  await github.octokit.graphql(enableAutoMergeMutation, {
    head: pullRequest.headSha,
    id: pullRequest.nodeId,
    ...(method !== null && { mergeMethod: method.toUpperCase() })
  })
  return method
}

export { enableAutoMerge, mergeMethods }
export type { MergeMethod }
