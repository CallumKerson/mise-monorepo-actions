/**
 * Builds a fixture monorepo in a temporary directory, with real git and real
 * mise, and points the action's environment at it as a runner would
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { onTestFinished, vi } from 'vitest'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'

const exec = promisify(execFile)

/** File paths, relative to the monorepo's root, and their contents */
type Files = Record<string, string>

interface Monorepo {
  /** The monorepo's root, which is also GITHUB_WORKSPACE */
  dir: string
  /** Runs git in the monorepo and returns its trimmed stdout */
  git: (...args: string[]) => Promise<string>
  /** Writes the files and commits them */
  commit: (files: Files, message?: string) => Promise<string>
  /** Makes the run's triggering event `name`, with webhook `payload` */
  event: (name: string, payload?: object) => Promise<void>
}

// The fixture's own commits get a fixed identity; the action gets none
const author = {
  GIT_AUTHOR_EMAIL: 'fixture@example.com',
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.com',
  GIT_COMMITTER_NAME: 'Fixture'
}

/**
 * Root mise config for a monorepo whose projects are the given folders, each
 * with its own mise.toml. A folder with no manifest is no project to mise, so
 * each is a `custom:` project named after the folder.
 */
const rootConfig = (folders: string[]): string =>
  [
    `monorepo_root = true\n\n[monorepo]\nconfig_roots = ${JSON.stringify(folders)}\n`,
    ...folders.map(
      (folder) => `[monorepo.projects."custom:${folder}"]\nroot = "${folder}"\n`
    ),
    '[settings]\nexperimental = true\n'
  ].join('\n')

/**
 * Keeps the developer's own git and mise config, and mise's environment when
 * the tests run inside a mise task, out of the fixture, as on a clean runner
 */
const isolate = (home: string, dir: string): void => {
  for (const name of Object.keys(process.env)) {
    if (/^_*MISE_/u.test(name)) {
      vi.stubEnv(name, undefined)
    }
  }
  vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(home, 'gitconfig'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('MISE_GLOBAL_CONFIG_FILE', path.join(home, 'mise.toml'))
  vi.stubEnv('MISE_SYSTEM_CONFIG_FILE', path.join(home, 'system-mise.toml'))
  vi.stubEnv('MISE_CEILING_PATHS', path.dirname(dir))
  vi.stubEnv('MISE_TRUSTED_CONFIG_PATHS', dir)
  for (const name of [
    'GITHUB_BASE_REF',
    'GITHUB_EVENT_NAME',
    'GITHUB_EVENT_PATH',
    'GITHUB_HEAD_REF'
  ]) {
    vi.stubEnv(name, undefined)
  }
}

const writeFiles = async (dir: string, files: Files): Promise<void> => {
  for (const [file, contents] of Object.entries(files)) {
    const target = path.join(dir, file)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, contents)
  }
}

/**
 * Creates a monorepo whose first commit holds `files`. Unless `files` has its
 * own mise.toml, the root config makes each folder with a mise.toml a project.
 */
const createMonorepo = async (files: Files): Promise<Monorepo> => {
  const home = await mkdtemp(path.join(tmpdir(), 'mise-monorepo-actions-'))
  onTestFinished(async () => rm(home, { force: true, recursive: true }))
  const dir = path.join(home, 'repo')
  await mkdir(dir)

  isolate(home, dir)
  vi.stubEnv('GITHUB_WORKSPACE', dir)

  const git = async (...args: string[]): Promise<string> => {
    const { stdout } = await exec('git', args, {
      cwd: dir,
      env: { ...process.env, ...author }
    })
    return stdout.trim()
  }

  const commit = async (
    changes: Files,
    message = 'feat: change'
  ): Promise<string> => {
    await writeFiles(dir, changes)
    await git('add', '--', ...Object.keys(changes))
    await git('commit', '--quiet', '--message', message)
    return git('rev-parse', 'HEAD')
  }

  const event = async (name: string, payload: object = {}): Promise<void> => {
    const file = path.join(home, 'event.json')
    await writeFile(file, JSON.stringify(payload))
    vi.stubEnv('GITHUB_EVENT_NAME', name)
    vi.stubEnv('GITHUB_EVENT_PATH', file)
  }

  await git('init', '--quiet', '--initial-branch', 'main')
  const folders = Object.keys(files)
    .filter((file) => path.basename(file) === 'mise.toml')
    .map((file) => path.dirname(file))
    .filter((folder) => folder !== '.')
  const initial =
    '.config/mise.toml' in files
      ? files
      : { 'mise.toml': rootConfig(folders), ...files }
  await commit(initial, 'chore: start')

  return { commit, dir, event, git }
}

/** A project's mise.toml defining the named tasks, each echoing its name */
const tasks = (...names: string[]): string =>
  names.map((name) => `[tasks.${name}]\nrun = "echo ${name}"\n`).join('\n')

export { createMonorepo, tasks }
export type { Files, Monorepo }
