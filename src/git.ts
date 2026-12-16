import { lstat, readFile, realpath } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { capture } from './exec.js'
import path from 'node:path'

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

/** The paths that differ between `base` and HEAD, including both sides of renames. */
const filesChangedSince = async (
  dir: string,
  base: string
): Promise<string[]> =>
  paths(dir, 'diff', '--name-only', '--no-renames', base, 'HEAD')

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

/** The mode in HEAD and the resulting mode for each changed tracked path. */
const trackedChanges = async (
  dir: string
): Promise<Map<string, { before: string; after: string }>> => {
  const raw = await paths(
    dir,
    '-c',
    'core.filemode=true',
    'diff',
    '--raw',
    '--no-ext-diff',
    '--no-renames',
    'HEAD'
  )
  const entries = raw.values()
  const changes = new Map<string, { before: string; after: string }>()
  // With -z and rename detection off, each metadata field is followed by one path.
  for (const header of entries) {
    const file = entries.next()
    const [before, after] = header.slice(1).split(' ')
    if (file.done === true || !before || !after) {
      throw new Error('Git returned an incomplete working tree change')
    }
    changes.set(file.value, { after, before })
  }
  return changes
}

const absentMode = '000000'
const normalFileMode = '100644'
const submoduleMode = '160000'
const executableBits = 0o111

const changedPath = async (fullPath: string): Promise<Stats | null> =>
  lstat(fullPath).catch((error: unknown) => {
    const { code } = error as NodeJS.ErrnoException
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null
    }
    throw error
  })

const unsupportedChange = (file: string, reason: string): never => {
  throw new Error(
    `Cannot commit release change to ${file}: ${reason}. The signed commit API only accepts regular, non-executable file contents.`
  )
}

const executable = (mode: number): boolean =>
  // eslint-disable-next-line no-bitwise -- POSIX file modes are bit fields
  (mode & executableBits) !== 0

const unsupportedReason = async (
  fullPath: string,
  stat: Stats,
  change?: { before: string; after: string }
): Promise<string | null> => {
  if (stat.isSymbolicLink() || (await realpath(fullPath)) !== fullPath) {
    return 'symbolic links are unsupported'
  }
  if (!stat.isFile() || change?.after === submoduleMode) {
    return 'the path is not a regular file'
  }
  if (
    executable(stat.mode) ||
    (change && ![absentMode, normalFileMode].includes(change.before))
  ) {
    return 'the file mode cannot be preserved'
  }
  return null
}

const readChangedFile = async (
  dir: string,
  file: string,
  change?: { before: string; after: string }
): Promise<Buffer | null> => {
  const fullPath = path.join(dir, file)
  const stat = await changedPath(fullPath)
  if (stat === null || (stat.isDirectory() && change?.after === absentMode)) {
    return null
  }
  const reason = await unsupportedReason(fullPath, stat, change)
  if (reason !== null) {
    return unsupportedChange(file, reason)
  }
  return readFile(fullPath)
}

/**
 * The files in `dir`'s working tree that differ from HEAD, staged or not,
 * plus untracked files git doesn't ignore, sorted by path. A rename is a
 * deletion and an addition. Reject modes the signed commit API can't write.
 */
const workingTreeChanges = async (dir: string): Promise<FileChanges> => {
  const [changed, untracked, root] = await Promise.all([
    trackedChanges(dir),
    paths(dir, 'ls-files', '--others', '--exclude-standard', '--full-name'),
    realpath(dir)
  ])
  const files = [...new Set([...changed.keys(), ...untracked])].toSorted()
  const read = await Promise.all(
    files.map(async (file) => ({
      contents: await readChangedFile(root, file, changed.get(file)),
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
