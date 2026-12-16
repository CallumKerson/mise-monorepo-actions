/**
 * Puts a fake `mise` first on PATH, or takes mise off PATH, so tests choose
 * the mise an action finds without depending on the one installed
 */
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { onTestFinished, vi } from 'vitest'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'

const exec = promisify(execFile)

/** The absolute path of `command` on the current PATH */
const which = async (command: string): Promise<string> => {
  const { stdout } = await exec('which', [command])
  return stdout.trim()
}

/** `value` in single quotes, so the shell reads it literally */
const shellQuote = (value: string): string =>
  `'${value.replaceAll("'", "'\\''")}'`

/** A new empty folder, removed when the test ends */
const temporaryBin = async (): Promise<string> => {
  const home = await mkdtemp(path.join(tmpdir(), 'mise-monorepo-actions-bin-'))
  onTestFinished(async () => rm(home, { force: true, recursive: true }))
  const bin = path.join(home, 'bin')
  await mkdir(bin)
  return bin
}

/**
 * Puts a `mise` first on PATH whose `mise --version` prints `output`. Every
 * other command goes to the real mise, so the action can carry on past the
 * version check.
 */
const fakeMise = async (output: string): Promise<void> => {
  const real = await which('mise')
  const bin = await temporaryBin()
  const script = path.join(bin, 'mise')
  await writeFile(
    script,
    [
      '#!/bin/sh',
      'if [ "$1" = --version ]; then',
      `  printf '%s\\n' ${shellQuote(output)}`,
      'else',
      `  exec ${shellQuote(real)} "$@"`,
      'fi',
      ''
    ].join('\n')
  )
  await chmod(script, 0o755)
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH ?? ''}`)
}

/** Leaves only git on PATH, so mise isn't found */
const hideMise = async (): Promise<void> => {
  const git = await which('git')
  const bin = await temporaryBin()
  await symlink(git, path.join(bin, 'git'))
  vi.stubEnv('PATH', bin)
}

export { fakeMise, hideMise }
