import { createMonorepo, tasks } from '../__fixtures__/monorepo.js'
import { describe, expect, it, vi } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { createGitHub } from '../__fixtures__/github.js'
import { execFile } from 'node:child_process'
import { parse } from 'yaml'
import path from 'node:path'
import { promisify } from 'node:util'

vi.setConfig({ testTimeout: 30_000 })

const exec = promisify(execFile)

interface ActionMetadata {
  inputs?: Record<string, { default?: string; required?: boolean }>
  outputs?: Record<string, unknown>
  runs: { main: string; using: string }
}

/** Run the entry declared in the manifest with the runner's file commands. */
const runEntry = async (
  action: string,
  cwd: string,
  inputs: Record<string, string> = {}
): Promise<(name: string) => string> => {
  const dir = path.resolve(import.meta.dirname, '..', action)
  const output = path.join(cwd, '.git', 'action-output')
  const summary = path.join(cwd, '.git', 'action-summary')
  const metadata = parse(
    await readFile(path.join(dir, 'action.yml'), 'utf8')
  ) as ActionMetadata

  if (metadata.runs.using !== 'node24') {
    throw new Error(`${action} does not declare the Node 24 runtime`)
  }

  const env = {
    ...process.env,
    GITHUB_OUTPUT: output,
    GITHUB_STEP_SUMMARY: summary
  }
  for (const [name, spec] of Object.entries(metadata.inputs ?? {})) {
    const value = inputs[name] ?? spec.default ?? ''
    if (spec.required === true && value === '') {
      throw new Error(`${action} requires input ${name}`)
    }
    Object.assign(env, { [`INPUT_${name.toUpperCase()}`]: value })
  }
  await Promise.all([writeFile(output, ''), writeFile(summary, '')])
  try {
    await exec(process.execPath, [path.resolve(dir, metadata.runs.main)], {
      cwd,
      env
    })
  } catch (error: unknown) {
    const { stdout, stderr } = error as { stdout?: string; stderr?: string }
    throw new Error(
      `${action} failed to launch or run\n${stdout ?? ''}\n${stderr ?? ''}`,
      { cause: error }
    )
  }

  const lines = (await readFile(output, 'utf8')).split(/\r?\n/u)
  const outputs = new Map<string, string>()
  for (let line = 0; line < lines.length - 1;) {
    const [key, delimiter] = (lines[line] ?? '').split('<<')
    if (!key || !delimiter) {
      throw new Error(`${action} wrote an invalid output on line ${line + 1}`)
    }
    const end = lines.indexOf(delimiter, line + 1)
    if (end === -1) {
      throw new Error(`${action} did not close output ${key}`)
    }
    outputs.set(key, lines.slice(line + 1, end).join('\n'))
    line = end + 1
  }
  for (const name of Object.keys(metadata.outputs ?? {})) {
    if (!outputs.has(name)) {
      throw new Error(`${action} did not produce output ${name}`)
    }
  }

  return (name) => {
    const value = outputs.get(name)
    if (value === undefined) {
      throw new Error(`${action} did not produce output ${name}`)
    }
    return value
  }
}

describe('committed action entry points', () => {
  it('runs all five committed entries through a release', async () => {
    expect.hasAssertions()

    const token = 'test-token'
    const version = '1.2.0'
    const tag = `web-v${version}`
    const repo = await createMonorepo({
      'web/index.ts': 'export {}',
      'web/mise.toml': [
        tasks('test'),
        '[tasks.next-version]',
        `run = "echo ${version}"`,
        '[tasks.prepare-release]',
        'run = \'echo "$RELEASE_VERSION" > VERSION && echo "Release notes"\'',
        ''
      ].join('\n')
    })
    const github = await createGitHub()
    github.repository.refs.set(
      'heads/main',
      await repo.git('rev-parse', 'HEAD')
    )

    const affected = await runEntry('affected', repo.dir)

    expect({
      any: affected('any'),
      matrix: JSON.parse(affected('matrix'))
    }).toMatchObject({
      any: 'true',
      matrix: { include: [{ project: 'web', tasks: '//web:test' }] }
    })

    const plan = await runEntry('release/plan', repo.dir, { token })

    expect(JSON.parse(plan('releases'))).toStrictEqual([
      { package: 'web', version }
    ])

    const prepare = await runEntry('release/prepare', repo.dir, {
      package: 'web',
      token
    })

    const [pr] = github.repository.pullRequests
    if (pr === undefined) {
      throw new Error('release/prepare did not create a pull request')
    }

    expect({
      number: prepare('pull-request-number'),
      operation: prepare('operation'),
      pr
    }).toMatchObject({
      number: '1',
      operation: 'created',
      pr: {
        base: 'main',
        body: 'Release notes',
        head: 'release/web',
        title: `chore(release): web v${version}`
      }
    })

    // Simulate the merge on the default branch before starting a new workflow.
    const sha = await repo.commit({ 'web/VERSION': `${version}\n` }, pr.title)
    pr.mergedAt = '2026-01-01T00:01:00Z'
    pr.mergeCommitSha = sha
    pr.state = 'closed'
    github.repository.refs.set('heads/main', sha)

    const draft = await runEntry('release/draft', repo.dir, { token })

    expect({
      output: JSON.parse(draft('releases')),
      releases: github.repository.releases,
      tagSha: github.repository.refs.get(`tags/${tag}`)
    }).toMatchObject({
      output: [
        {
          package: 'web',
          sha,
          tag,
          url: `https://github.com/${github.repository.owner}/${github.repository.name}/releases/tag/${tag}`,
          version
        }
      ],
      releases: [{ body: pr.body, draft: true, tagName: tag }],
      tagSha: sha
    })

    const publish = await runEntry('release/publish', repo.dir, { tag, token })

    expect({
      operation: publish('operation'),
      releases: github.repository.releases
    }).toMatchObject({
      operation: 'published',
      releases: [{ draft: false, latest: false, tagName: tag }]
    })
  })
})

describe('repository CI', () => {
  const all = ['affected', 'release', 'shared']

  it.each([
    { file: 'affected/git.ts', projects: ['affected'] },
    { file: 'release/working-tree.ts', projects: ['release'] },
    { file: 'shared/git.ts', projects: all },
    { file: 'shared/__tests__/mise-version.test.ts', projects: all },
    { file: '__fixtures__/core.ts', projects: all },
    { file: 'tsconfig.json', projects: all },
    { file: 'README.md', projects: [] },
    { file: 'dist/affected.js', projects: [] }
  ])('plans jobs for $file', async ({ file, projects }) => {
    expect.hasAssertions()

    const configs = [
      '.config/mise.toml',
      '.config/mise.ci.toml',
      'affected/.config/mise.toml',
      'release/.config/mise.toml',
      'shared/.config/mise.toml',
      'package.json',
      'pnpm-workspace.yaml'
    ]
    const files = await Promise.all(
      configs.map(async (name) => {
        const filePath = path.resolve(import.meta.dirname, '..', name)
        return [name, await readFile(filePath, 'utf8')] as const
      })
    )
    const repo = await createMonorepo(Object.fromEntries(files))
    const base = await repo.git('rev-parse', 'HEAD')
    await repo.commit({ [file]: 'change' })
    vi.stubEnv('MISE_ENV', 'ci')

    const plan = await runEntry('affected', repo.dir, { base, tasks: 'verify' })

    expect(plan('any')).toBe(String(projects.length > 0))
    expect(JSON.parse(plan('matrix'))).toMatchObject({
      include: projects.map((project) => ({
        project,
        tasks: `//${project}:verify`
      }))
    })
  })
})
