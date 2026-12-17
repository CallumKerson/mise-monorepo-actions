/** Comments on pull requests, each at most once */
import type { GitHub } from './client.js'

/**
 * Comments `body` on pull request `number` unless a comment there already
 * holds `marker`. Returns whether it commented.
 */
const commentOnce = async (
  { octokit, repository }: GitHub,
  number: number,
  { body, marker }: { body: string; marker: string }
): Promise<boolean> => {
  const repo = { owner: repository.owner, repo: repository.name }
  const comments = await octokit.paginate(octokit.rest.issues.listComments, {
    ...repo,
    issue_number: number,
    per_page: 100
  })
  if (comments.some((comment) => comment.body?.includes(marker) === true)) {
    return false
  }
  await octokit.rest.issues.createComment({
    ...repo,
    body: `${body}\n\n${marker}`,
    issue_number: number
  })
  return true
}

export { commentOnce }
