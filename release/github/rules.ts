import {
  type GitHub,
  forbidden,
  isRateLimited,
  notFound,
  statusOf
} from './client.js'

type BranchRules = Awaited<
  ReturnType<GitHub['octokit']['rest']['repos']['getBranchRules']>
>['data']

/**
 * The rules rulesets apply to `branch`. There are none on a plan without
 * rulesets, where GitHub refuses to list them.
 */
const branchRules = async (
  { octokit, repository }: GitHub,
  branch: string
): Promise<BranchRules> => {
  try {
    return await octokit.paginate(octokit.rest.repos.getBranchRules, {
      branch,
      owner: repository.owner,
      repo: repository.name
    })
  } catch (error: unknown) {
    const status = statusOf(error)
    const message = error instanceof Error ? error.message : String(error)
    if (
      (status === forbidden || status === notFound) &&
      !isRateLimited(status, message, error)
    ) {
      return []
    }
    throw error
  }
}

export { branchRules }
