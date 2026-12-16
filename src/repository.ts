/**
 * The GitHub repository the run belongs to, from the runner's environment
 */

interface Repository {
  owner: string
  name: string
  /** The repository's web page, such as `https://github.com/acme/monorepo` */
  url: string
}

/** Reads the repository from `GITHUB_REPOSITORY` and `GITHUB_SERVER_URL` */
const currentRepository = (): Repository => {
  const [owner = '', name = ''] = (process.env.GITHUB_REPOSITORY ?? '').split(
    '/'
  )
  if (owner === '' || name === '') {
    throw new Error(
      'GITHUB_REPOSITORY is not set to owner/name, as GitHub Actions sets it'
    )
  }
  const server = process.env.GITHUB_SERVER_URL ?? 'https://github.com'
  return { name, owner, url: `${server}/${owner}/${name}` }
}

export { currentRepository }
export type { Repository }
