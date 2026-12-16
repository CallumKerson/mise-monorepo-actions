import { capture } from './exec.js'

/** The empty tree, `git hash-object -t tree /dev/null`, in every repository */
const emptyTree = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

/** Git config for commit-tree, which needs an identity a runner doesn't have */
const identity = [
  '-c',
  'user.name=mise-monorepo-actions',
  '-c',
  'user.email=mise-monorepo-actions@invalid',
  '-c',
  'commit.gpgSign=false'
]

/**
 * A base and head between which every file in `head`'s tree was added: two
 * unreferenced commits, one with an empty tree and one with `head`'s tree, as
 * mise's `--affected` has no "everything" mode
 */
const fullRunRevisions = async (
  dir: string,
  head = 'HEAD'
): Promise<{ base: string; head: string }> => {
  const commitTree = async (...args: string[]): Promise<string> =>
    (await capture('git', [...identity, 'commit-tree', ...args], dir)).trim()
  const base = await commitTree(emptyTree, '-m', 'Nothing')
  return {
    base,
    head: await commitTree(`${head}^{tree}`, '-p', base, '-m', 'Everything')
  }
}

export { fullRunRevisions }
