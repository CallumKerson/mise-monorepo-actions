/**
 * The CodeQL languages of the event's changes, by file extension, in the
 * names the CodeQL action's `languages` input takes
 */
import path from 'node:path'

/**
 * Source file extensions and their CodeQL language, from CodeQL's supported
 * languages. Manifests, lockfiles and config files start no scan, as a
 * dependency bump changes no code CodeQL reads.
 */
const extensionLanguages: Record<string, string> = {
  '.c': 'c-cpp',
  '.c++': 'c-cpp',
  '.cc': 'c-cpp',
  '.cjs': 'javascript-typescript',
  '.cpp': 'c-cpp',
  '.cs': 'csharp',
  '.cshtml': 'csharp',
  '.cts': 'javascript-typescript',
  '.cxx': 'c-cpp',
  '.erb': 'ruby',
  '.go': 'go',
  '.h': 'c-cpp',
  '.h++': 'c-cpp',
  '.hh': 'c-cpp',
  '.hpp': 'c-cpp',
  '.hxx': 'c-cpp',
  '.java': 'java-kotlin',
  '.js': 'javascript-typescript',
  '.jsx': 'javascript-typescript',
  '.kt': 'java-kotlin',
  '.mjs': 'javascript-typescript',
  '.mts': 'javascript-typescript',
  '.py': 'python',
  '.pyi': 'python',
  '.rb': 'ruby',
  '.rs': 'rust',
  '.swift': 'swift',
  '.ts': 'javascript-typescript',
  '.tsx': 'javascript-typescript',
  '.vue': 'javascript-typescript'
}

/** Whether `file` is a workflow or an action's metadata, which CodeQL scans */
const isWorkflowOrAction = (file: string): boolean => {
  const extension = path.posix.extname(file)
  if (extension !== '.yml' && extension !== '.yaml') {
    return false
  }
  return (
    path.posix.dirname(file) === '.github/workflows' ||
    path.posix.basename(file, extension) === 'action'
  )
}

/** The CodeQL language of `file`, or empty if CodeQL doesn't scan it */
const languageOf = (file: string): string =>
  isWorkflowOrAction(file)
    ? 'actions'
    : (extensionLanguages[path.posix.extname(file).toLowerCase()] ?? '')

/** The CodeQL languages of `files`, sorted, each once */
const codeqlLanguages = (files: string[]): string[] =>
  [...new Set(files.map((file) => languageOf(file)))]
    .filter((language) => language !== '')
    .toSorted()

export { codeqlLanguages }
