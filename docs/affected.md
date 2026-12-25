# Affected CI

`affected` asks mise which projects a change affects, and returns a job matrix
with one entry per project. It only plans: your workflow runs the matrix.

## When to use it

Use it when a full test run is slow enough that skipping unaffected projects
pays for the extra planning job, or when you want a separate result for each
project.

You may not need it when:

- The whole suite runs in a minute or two. `mise run` in one job is simpler.
- You want one job, not one per project. Run
  `mise run --affected --affected-base <revision> test` yourself.
- Most changes touch files every project depends on, so everything runs anyway.

## Workflow

Each project needs a **gate task**: the one task that is its whole CI check,
`test` here. **Extra tasks**, such as `artefacts`, run in the same job when the
project defines them.

```yaml
name: CI
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
concurrency:
  group: ${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true

jobs:
  plan:
    runs-on: ubuntu-latest
    outputs:
      any: ${{ steps.plan.outputs.any }}
      matrix: ${{ steps.plan.outputs.matrix }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
        with:
          fetch-depth: 0  # the action needs the full history
          persist-credentials: false
      - uses: jdx/mise-action@ea69a564b0fc6275e517b0f8e00bb1c5cb3cbedd  # v5.6.1
        with:
          install: false  # planning needs only mise itself
      - id: plan
        uses: CallumKerson/mise-monorepo-actions/affected@8fedb8192929d94dcf99c4dc42be12f0e5eb8e91  # affected-v0.3.0
        with:
          tasks: test artefacts  # the gate task, then any extras

  test:
    needs: plan
    if: needs.plan.outputs.any == 'true'
    name: test ${{ matrix.project }}
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix: ${{ fromJSON(needs.plan.outputs.matrix) }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
        with:
          persist-credentials: false
      - uses: jdx/mise-action@ea69a564b0fc6275e517b0f8e00bb1c5cb3cbedd  # v5.6.1
      - name: Run the project's tasks
        shell: bash
        env:
          TASKS: ${{ matrix.tasks }}
        run: |
          # Splits on spaces, so folder names can't contain any
          read -ra tasks <<< "$TASKS"
          mise run "${tasks[@]}"

  ci:
    needs: [plan, test]
    if: always()
    runs-on: ubuntu-latest
    steps:
      - name: Check that every job passed
        env:
          PLAN: ${{ needs.plan.result }}
          TEST: ${{ needs.test.result }}
          WANT: ${{ needs.plan.outputs.any == 'true' && 'success' || 'skipped' }}
        run: test "$PLAN" = success && test "$TEST" = "$WANT"
```

Make `ci` the required check. The matrix job names change with every pull
request, so they can't be required themselves. `ci` lets the test job skip only
when there was nothing to test.

A project that also builds artefacts would have this `mise.toml`:

```toml
[tasks.test]
run = "npm test"

[tasks.artefacts]
depends = ["test"]
run = "npm run build"
```

Both run in one `mise run`, so `test` runs once.

## Which projects run

| Event | What is planned |
| --- | --- |
| `pull_request` | Projects affected since the merge base with the target branch |
| Any other, such as `push` or `schedule` | Every project |

If a pull request has no merge base, every project is planned.

To change this, set `base` to a revision to compare with, or `full: true` to
plan everything. `full` wins if you set both.

mise decides what is affected: a project with changed files, and every project
that depends on it. The job summary lists each one with the reason. To stop
files such as docs from affecting anything, list them in `affected_ignore` under
`[monorepo]` in your root mise config.

A folder that is no mise project still gets a job if mise selects its gate task.

## How tasks become jobs

- A folder gets a job only if its gate task is selected. Extra tasks alone don't
  create one.
- If one job's tasks depend on another project's gate, that gate runs there and
  gets no job of its own. For example, a gate in `apps/web` with
  `depends = ["//libs/core:test"]` covers `libs/core`.
- A task that several jobs depend on runs once in each of them.

## Projects without a gate task

The action fails if any project has no gate task, so that a new project can't go
untested by accident. `custom:` projects, the ones you declare by hand in
`[monorepo.projects]`, are exempt.

If it fails for a project that does have the task, check that `config_roots`
includes its folder. Set `require-task: false` to turn the check off.

## Options

[`affected/action.yml`](../affected/action.yml) describes every input and
output. These need more explanation.

### Skip tools the test jobs don't need

If a mise config file holds only tools that tests can do without, such as
linters, name it in `disable-tools-file`. Pass the `disable-tools` output to the
test job, where mise won't install them:

```yaml
env:
  MISE_DISABLE_TOOLS: ${{ needs.plan.outputs.disable-tools }}
```

### Name jobs and cache keys

Each matrix entry has these fields:

| Field | Example | Use |
| --- | --- | --- |
| `project` | `apps/web` | The folder, `.` for the root |
| `project-key` | `apps:web` | The folder with no `/`, for cache keys |
| `ecosystems` | `cargo-node` | The ecosystems its tasks run in, for choosing caches |
| `tasks` | `//apps/web:test` | What to pass to `mise run` |

`tasks` joins several tasks with `:::`. `ecosystems` is empty for a folder that
is no project.

### React to the changed files

`changed-files` lists the files the event changed, and `languages` lists their
[CodeQL](https://codeql.github.com) languages, so you can skip scans a change
doesn't need. Both describe the event, whatever `base` and `full` say. On a push
they cover the pushed commits, even though every project is planned.
