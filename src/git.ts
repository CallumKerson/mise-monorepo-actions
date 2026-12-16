import { capture } from './exec.js'
import path from 'node:path'
import { readFile } from 'node:fs/promises'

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
 * A base and head between which every file in `HEAD`'s tree was added: two
 * unreferenced commits, one with an empty tree and one with `HEAD`'s tree, as
 * mise's `--affected` has no "everything" mode
 */
const fullRunRevisions = async (
  dir: string
): Promise<{ base: string; head: string }> => {
  const commitTree = async (...args: string[]): Promise<string> =>
    (
      await capture('git', [...identity, 'commit-tree', ...args], { cwd: dir })
    ).trim()
  const base = await commitTree(emptyTree, '-m', 'Nothing')
  return {
    base,
    head: await commitTree('HEAD^{tree}', '-p', base, '-m', 'Everything')
  }
}

/** The paths git prints with `-z`, NUL-separated and unquoted */
const paths = async (dir: string, ...args: string[]): Promise<string[]> =>
  (
    await capture('git', ['-c', 'core.quotePath=false', ...args, '-z'], {
      cwd: dir
    })
  )
    .split('\0')
    .filter((file) => file !== '')

/**
 * The merge base of `ref` and HEAD, or empty when `ref` is missing or they
 * share no history
 */
const mergeBase = async (dir: string, ref: string): Promise<string> => {
  try {
    return (
      await capture('git', ['merge-base', ref, 'HEAD'], { cwd: dir })
    ).trim()
  } catch {
    return ''
  }
}

/**
 * The SHA of the commit `revision` names in the clone, or empty when there is
 * none. `revision` is never read as an option, even when it starts with `-`.
 */
const commitOf = async (dir: string, revision: string): Promise<string> => {
  try {
    return (
      await capture(
        'git',
        [
          'rev-parse',
          '--verify',
          '--quiet',
          '--end-of-options',
          `${revision}^{commit}`
        ],
        { cwd: dir }
      )
    ).trim()
  } catch {
    return ''
  }
}

/** The files that differ between `base` and HEAD, sorted */
const filesChangedSince = async (
  dir: string,
  base: string
): Promise<string[]> => paths(dir, 'diff', '--name-only', base, 'HEAD')

/** Every file in HEAD, sorted */
const allFiles = async (dir: string): Promise<string[]> =>
  paths(dir, 'ls-tree', '-r', '--name-only', 'HEAD')

/** Whether the clone in `dir` is shallow */
const isShallow = async (dir: string): Promise<boolean> =>
  (
    await capture('git', ['rev-parse', '--is-shallow-repository'], { cwd: dir })
  ).trim() === 'true'

/** Check the index and working tree even if git normally hides untracked files */
const isClean = async (dir: string): Promise<boolean> =>
  (await paths(dir, 'status', '--porcelain', '--untracked-files=normal'))
    .length === 0

/** The files a commit of the working tree would add, change or delete */
interface FileChanges {
  /** Each file added or changed, relative to the root, and its contents */
  additions: { path: string; contents: Buffer }[]
  /** Each file deleted, relative to the root */
  deletions: string[]
}

/**
 * The files in `dir`'s working tree that differ from HEAD, staged or not,
 * plus untracked files git doesn't ignore, sorted by path. A rename is a
 * deletion and an addition. Only contents count: the commit API can't set a
 * file's mode, so a symlink is committed as a file holding its target's
 * contents, and an exec bit, added or removed, is lost.
 */
const workingTreeChanges = async (dir: string): Promise<FileChanges> => {
  const [changed, untracked] = await Promise.all([
    paths(dir, 'diff', '--name-only', '--no-renames', 'HEAD'),
    paths(dir, 'ls-files', '--others', '--exclude-standard', '--full-name')
  ])
  const files = [...new Set([...changed, ...untracked])].toSorted()
  const read = await Promise.all(
    files.map(async (file) => ({
      contents: await readFile(path.join(dir, file)).catch((error: unknown) => {
        if ((error as { code?: string }).code === 'ENOENT') {
          return null
        }
        throw error
      }),
      path: file
    }))
  )
  return {
    additions: read.flatMap(({ contents, path: file }) =>
      contents === null ? [] : [{ contents, path: file }]
    ),
    deletions: read
      .filter(({ contents }) => contents === null)
      .map((file) => file.path)
  }
}

export {
  allFiles,
  commitOf,
  filesChangedSince,
  fullRunRevisions,
  isClean,
  isShallow,
  mergeBase,
  workingTreeChanges
}
export type { FileChanges }
