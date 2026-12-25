# mise-monorepo-actions

GitHub Actions for monorepos that use [mise](https://mise.jdx.dev) tasks and
its `--affected` project graph.

The examples below pin the latest [releases](https://github.com/CallumKerson/mise-monorepo-actions/releases).
Renovate updates them shortly after each one.

## Working on this repository

The two packages share `shared/` and the root Node toolchain, and each commits
its own bundle in its `dist/`. Keep changes specific to one package in its
own directory, including its tests. Run `mise run build` after changing the
action code.

Run `mise run test:affected` to compare with `origin/main`, or `mise run test`
for the full suite. Run one project with `mise run //affected:verify`,
`mise run //release:verify` or `mise run //shared:verify`. Each `verify` type
checks its project, everything it imports included, then runs its tests.

CI uses `$/affected` to plan one job per affected project on pull requests
and every job on main, so its workflow doubles as an example. A package
change selects just that package. Changes to the shared library select the
library and both consumers. A root file change, such as a linter config, a
tool version or the lockfile, selects the root and all three packages. Each
package runs its `verify` task twice: once with the latest mise and once with
the oldest the actions support. The root's `verify`, defined only in the `ci`
mise environment, runs hk on every file. The lint job runs `mise run lint`,
hk's checks on the files changed since the merge base, and its dist step
always checks that each `dist/` is a fresh build. Use `ci` as the required
check. It accepts skipped test jobs only when the planner selected no
projects.

The release workflow releases `affected` and `release` with the repository's
own release actions.

## Setup

`affected`, `release/comment`, `release/reconcile`, `release/plan` and
`release/propose` run mise, and need mise 2026.12.8 or later on `PATH`: older
mise's `--affected` selects fewer tasks than it should without failing.
Install it in an earlier step with `jdx/mise-action`, whose latest mise is new
enough; if you pin its `version`, pin 2026.12.8 or later. Each of those
actions checks the version before it does anything else, and fails naming the
fix when mise is missing or too old.
`release/publish` runs no mise, so it needs none.

## Affected CI

Put this workflow in `.github/workflows/affected.yml`. Pin the action to the
full commit SHA of the `affected-v<version>` tag you use, with its tag as a
version comment. This example uses `test` as the gate and `artefacts` as an optional
extra.

```yaml
name: Affected CI
on:
  pull_request:
  push:
    branches: [main]
  workflow_dispatch:
permissions:
  contents: read
concurrency:
  group: ${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true

jobs:
  plan:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    outputs:
      any: ${{ steps.plan.outputs.any }}
      matrix: ${{ steps.plan.outputs.matrix }}
      disable-tools: ${{ steps.plan.outputs.disable-tools }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: jdx/mise-action@ea69a564b0fc6275e517b0f8e00bb1c5cb3cbedd  # v5.6.1
        with:
          version: '2026.12.8'
      - id: plan
        uses: CallumKerson/mise-monorepo-actions/affected@8fedb8192929d94dcf99c4dc42be12f0e5eb8e91  # affected-v0.3.0
        with:
          tasks: test artefacts
          # Optional if this file lists tools no test job needs:
          # disable-tools-file: .config/mise/linters.toml

  test:
    needs: plan
    if: needs.plan.outputs.any == 'true'
    runs-on: ubuntu-latest
    timeout-minutes: 15
    name: Test ${{ matrix.project-key }} (${{ matrix.ecosystems || 'custom' }})
    strategy:
      fail-fast: false
      matrix: ${{ fromJSON(needs.plan.outputs.matrix) }}
    env:
      MISE_DISABLE_TOOLS: ${{ needs.plan.outputs.disable-tools }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: jdx/mise-action@ea69a564b0fc6275e517b0f8e00bb1c5cb3cbedd  # v5.6.1
        with:
          version: '2026.12.8'
      - name: Run selected tasks
        env:
          TASKS: ${{ matrix.tasks }}
        run: |
          args=()
          while [[ "$TASKS" == *' ::: '* ]]; do
            args+=("${TASKS%% ::: *}" :::)
            TASKS="${TASKS#* ::: }"
          done
          mise run "${args[@]}" "$TASKS"
```

For example, `apps/web/mise.toml` can contain both tasks:

```toml
[tasks.test]
run = "echo test web"

[tasks.artefacts]
depends = ["test"]
run = "echo build web"
```

Give `apps/api/mise.toml` only a `test` task. A full run selects both folders.
Mise runs web's test and artefacts together, so their shared dependency runs
once in that job. The API job runs just its test. An extra defined in a folder
without a gate cannot create a job by itself. A surviving job can cover
another folder's gate through a task dependency. If no job is needed, the
planner returns `any=false` and `{"include":[]}`.

By default the coverage check requires a gate on each non-`custom:` project.
When upgrading from a version that exempted project dependencies, give
each previously exempt project its own gate and check that `config_roots`
loads its mise config. To run a library's checks in the app's job, make
the app's gate task depend on the library's gate, for example with
`depends = ["//libs/core:test"]`. Set `require-task: false` to turn off
the coverage check.

Folders outside the project graph can still get a job if mise selects
their gate. The `project-key` output uses
`:` in place of `/`, for example `apps:web`. The `ecosystems` output describes
the ecosystems of the projects a job's tasks run in. Both can help name jobs
or cache entries. `disable-tools-file` lists tools to omit from the job's mise
installation and is optional.

On pull requests the planner compares against the merge base with the target
branch, falling back to a full run when that base is unavailable. Pushes,
schedules and manual runs plan every affected folder as if every file had
changed. A `base` input overrides the planning revision, and `full: true`
takes precedence over even an explicit base. The `changed-files` and
`languages` outputs always describe the event. They use the merge base on
pull requests and the `before` commit on pushes when available, including
both paths of renames. When no event base is available, they use the full tree.

## Releases

Pin to the full commit SHA of the release you use and add its tag as a
version comment, as these examples do. To use another release, swap in the SHA
of its `release-v<version>` tag and update the comment to match.

`release/reconcile` tags each merged release pull request and drafts its
release, `release/plan` lists the packages with something to release, and
`release/propose` opens one package's release pull request, so run it over that
list as a matrix, with one job per package. `release/reconcile` and
`release/plan` can run side by side: plan skips any package whose latest merged
release isn't published yet, whether reconcile has drafted it or not.

`release/propose` and `release/publish` each take one package, so in a matrix
with `fail-fast: false` one package's failure doesn't stop the others.
`release/plan` and `release/reconcile` check every package in one job, and
stop at the first that fails. They then set no `releases` output, so GitHub
skips the jobs that need them, for every package. The error names the package,
and the task if one failed. Fix the cause and rerun the workflow: both check
every package again, and `release/reconcile` keeps the drafts it already made
and lists them with the new ones.

Only pull requests from `release/<name>` into the repository's default
branch count towards drafts and pending releases. If an open pull request
uses that head for a different base, `release/propose` fails before changing
the branch or any pull request. Close or retarget the conflicting pull
request before retrying.

`release/reconcile` checks every package on every run. For each package's latest
merged release pull request, found through the API so any merge method works,
it creates the tag `<name>-v<version>` (`v<version>` for the root package) at
the pull request's merge commit, then a draft release titled
`<name> v<version>` (`v<version>`) with the pull request's body as its
notes. A tag that is already at the merge commit is reused; one at another
commit fails the action, as does a title that no longer reads as a release.
It checks the tag of a draft made before too, and recreates a missing one.

If GitHub fails while `release/propose` updates a pull request, its branch can
hold one version's files under another version's title. The next run repairs an
open pull request. If it merges first, `release/reconcile` fails before
tagging, because the release commit names a different version from the title.
Change the merged pull request's title to the version in the error, correct
its description, then rerun the workflow. Your own commits on the release
branch, and GitHub's **Update branch** button, don't cause this error.

The `releases` output lists each draft as
`{package, version, tag, sha, url, root}`, drafts from earlier runs included,
so your asset jobs can build from each tag and a rerun can finish a half-done
release. `root` is the package's folder relative to the repository root, or
`.` for the root package. `release/plan`'s `releases` output lists
`{package, version, root}`.

A package releases one version at a time. Until its draft is published,
`release/plan` leaves the package out and `release/propose` skips it, so no
newer release pull request can merge and strand the draft. If an asset job
keeps failing, fix it and rerun the workflow, or publish the draft by hand;
the next run then plans the package again. Deleting the draft doesn't
release the package, as `release/reconcile` makes it again.

`release/reconcile`, `release/plan` and `release/propose` need mise 2026.12.8 or
later, as in [Setup](#setup).

`release/reconcile` finds the packages as `release/plan` and `release/propose`
do: every project that defines the `next-version` task is a package, and must
define `prepare-release` too. If you rename those tasks, pass the same
`next-version-task` and `prepare-release-task` inputs to all three. Reconcile
reads them only to find the packages; it runs neither.

Package names must have distinct tag patterns. For example, `web` and
`web-v2` cannot be released together because the pattern for `web` also
matches `web-v2-v1.0.0`. Rename one folder if discovery reports a conflict.
Check historical tags when renaming or removing a package, since a task
can still match an existing tag from a package that is no longer configured.

`release/propose` runs the package's `next-version` task, then its
`prepare-release` task with `RELEASE_VERSION`, `RELEASE_TAG` and `RELEASE_URL`
set, and commits the files that task changed through the API, so GitHub signs
the commit. The commit's parent is the default branch's head, and
`release/<name>` moves straight to it, so an open release pull request never
loses its commits and GitHub never closes it. The pull request is titled
`chore(release): <name> v<version>`, or `chore(release): v<version>` for the
root package, and its body is whatever `prepare-release` prints. The checkout
must match the default branch's head. Before writing to GitHub, the action
checks that the default branch and its head still match the ones it prepared
the release against. A mismatch skips the package with a warning.

Use a clean checkout for each package. Before running `next-version` and
again before running `prepare-release`, the action fails if it finds staged,
unstaged or untracked changes. Git-ignored build output is fine. Keep release
edits in `prepare-release`, including updates to a shared lockfile at the root.
See the [custom release task contract](docs/custom-release-tasks.md) for a
minimal task pair and the environment each action provides.

Use the same concurrency group in every job that proposes a given package's release,
as shown below. This lets one writer finish updating the release branch and
pull request before another starts.

Each package has at most one release pull request. When one is open and its
title, body or files no longer match, `release/propose` resets
`release/<name>` to the default branch's head, commits again and updates the
title and body, even when the version changed. It does the same for a pull
request that is only behind the default branch, when a ruleset requires
branches to be up to date before merging. It doesn't detect that setting in
classic branch protection. It leaves a pull request in a merge queue alone,
and skips one whose branch GitHub refuses to reset, such as under a ruleset,
each with a warning: the next push to the default branch retries it.

To release without merging by hand, set the `auto-merge` input of
`release/propose` to `auto`. It turns on GitHub's auto-merge as it opens the
pull request, which then merges once it meets the default branch's
requirements. `auto` uses the first of `merge`, `squash` and `rebase` that the
repository's settings and rulesets allow, or name one of those yourself, as
you must if only classic branch protection rules out merge commits. If the
default branch has a merge queue, the pull request joins it when ready, and
the queue's own setting decides the method.

Without a merge queue, the repository must allow auto-merge, and must require
at least one check or review, as GitHub refuses auto-merge when there is
nothing to wait for. If GitHub refuses, the action warns and leaves the pull
request open. It never turns auto-merge on for a pull request that is already
open, so to hold a release, turn auto-merge off on its pull request.

Pull requests, pushes and tags made with the workflow's own `GITHUB_TOKEN`
start no workflows, so give `release/reconcile` and `release/propose` a GitHub
App's token: then the release pull request runs your CI, its auto-merge
starts the workflows that run on the default branch, and each tag starts any
workflow that runs on tags. The App needs read and write access to contents
and pull requests.

`release/plan` changes nothing on GitHub, but its token still needs write access
to contents. GitHub lists draft releases only to tokens that can push, and
without them plan proposes the next version of a package whose draft is still
waiting to be published.

```yaml
on:
  push:
    branches: [main]

jobs:
  reconcile:
    runs-on: ubuntu-latest
    outputs:
      releases: ${{ steps.reconcile.outputs.releases }}
    steps:
      - id: app-token
        uses: actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc  # v3.4.0
        with:
          client-id: ${{ vars.RELEASE_APP_CLIENT_ID }}
          private-key: ${{ secrets.RELEASE_APP_PRIVATE_KEY }}
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
      - uses: jdx/mise-action@ea69a564b0fc6275e517b0f8e00bb1c5cb3cbedd  # v5.6.1
      - id: reconcile
        uses: CallumKerson/mise-monorepo-actions/release/reconcile@df7e176ebd211a2938acccf4c7bb253958a1157e  # release-v0.7.0
        with:
          token: ${{ steps.app-token.outputs.token }}

  plan:
    runs-on: ubuntu-latest
    permissions:
      contents: write  # GitHub hides draft releases from read-only tokens
    outputs:
      releases: ${{ steps.plan.outputs.releases }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
        with:
          fetch-depth: 0
      - uses: jdx/mise-action@ea69a564b0fc6275e517b0f8e00bb1c5cb3cbedd  # v5.6.1
      - id: plan
        uses: CallumKerson/mise-monorepo-actions/release/plan@df7e176ebd211a2938acccf4c7bb253958a1157e  # release-v0.7.0
        with:
          token: ${{ github.token }}

  propose:
    needs: plan
    if: needs.plan.outputs.releases != '[]'
    runs-on: ubuntu-latest
    concurrency:
      group: release-propose-${{ matrix.package }}
      cancel-in-progress: false
    strategy:
      fail-fast: false
      matrix:
        include: ${{ fromJSON(needs.plan.outputs.releases) }}
    steps:
      - id: app-token
        uses: actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc  # v3.4.0
        with:
          client-id: ${{ vars.RELEASE_APP_CLIENT_ID }}
          private-key: ${{ secrets.RELEASE_APP_PRIVATE_KEY }}
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
        with:
          fetch-depth: 0
      - uses: jdx/mise-action@ea69a564b0fc6275e517b0f8e00bb1c5cb3cbedd  # v5.6.1
      - uses: CallumKerson/mise-monorepo-actions/release/propose@df7e176ebd211a2938acccf4c7bb253958a1157e  # release-v0.7.0
        with:
          package: ${{ matrix.package }}
          token: ${{ steps.app-token.outputs.token }}
```

Its outputs are the `version`, the `pull-request-number` and
`pull-request-url`, and the `operation`: `created`, `updated`, `unchanged` or
`skipped`. The `version` is the proposed version, also when the `operation` is
`skipped`.

### Default git-cliff tasks

The default tasks use conventional commits and Git tags to propose a version.
They look at the package, its dependencies and any extra paths passed to
git-cliff. The first release is `0.1.0`. After that, on a `0.x` version,
breaking changes and features bump the minor version, and other releasable
changes bump the patch version. From `1.0.0`, breaking changes bump the major
version, features the minor version, and other releasable changes the patch
version. A package with no releasable changes produces empty output.

The shipped config releases these commits, and lists them in the changelog and
release notes in this order:

1. **Breaking changes**: any type marked as breaking, such as `feat!`
1. **Features**: `feat`
1. **Fixes**: `fix`
1. **Performance**: `perf`
1. **Reverts**: `revert`
1. **Dependencies**: `fix(deps)`

Other types, including `build(deps)` and `chore(deps)`, don't cause a release
or appear in one. Use `fix(deps)` for updates to dependencies your package
ships. Renovate's `config:recommended` preset already does this for production
dependencies. For any others, add a `packageRules` entry that sets
`semanticCommitType` to `fix`. Reverts need the `revert:` type: git's
default `Revert "..."` message isn't a conventional commit, so it's left out.

Each entry is the commit's description, after its scope in bold if it has one:
`fix(parser): read tabs` becomes `**parser:** read tabs`. The package's own
name and `deps` aren't shown as scopes. In the changelog, a pull request number
that ends the subject, such as `(#12)`, links to the pull request. GitHub
links it in the release notes itself.

In the root mise config, add the following templates. These use mise's
experimental task templates and fetch the script and its config from the
same release. To use another release, change the tag in both URLs.

```toml
[settings]
experimental = true

[task_templates.release-next-version]
file = "git::https://github.com/CallumKerson/mise-monorepo-actions.git//release/tasks/release.sh?ref=release-v0.7.0"
tools = { git-cliff = "2.14.2" }
env = { RELEASE_TASK = "next-version" }

[task_templates.release-prepare]
file = "git::https://github.com/CallumKerson/mise-monorepo-actions.git//release/tasks/release.sh?ref=release-v0.7.0"
tools = { git-cliff = "2.14.2" }
env = { RELEASE_TASK = "prepare-release" }
```

Opt a project in with these entries in its mise config:

```toml
[tasks]
next-version = { extends = "release-next-version" }
prepare-release = { extends = "release-prepare" }
```

Both tasks need Bash and jq on `PATH`, which GitHub's runners and recent macOS
versions have.
Use the default space-delimited `paths-format`, or set `paths-format: json` in
plan and propose when a path contains whitespace. Set `RELEASE_EXTRA_PATHS` in
the package config to a space-delimited list or JSON array of extra paths
relative to the repository root. Set `RELEASE_CLIFF_CONFIG` to your own config
file, relative to the package folder or absolute.

`prepare-release` renders the release twice with git-cliff: once with
`RELEASE_OUTPUT=changelog`, which it prepends to `CHANGELOG.md`, and once
with `RELEASE_OUTPUT=notes`, which it prints for the pull request and
release. The shipped config gives only the changelog a heading,
`## [<tag>](<release URL>)`, as the pull request's and release's titles name
the version already. The link works once the release is published. Your own
config can read the variable with
`get_env(name="RELEASE_OUTPUT", default="changelog")` to do the same, or to
render anything else differently. A config that ignores it renders the same
text for both. It updates the package's static version in
`pyproject.toml`, `Cargo.toml` or `package.json`, in that order, or writes
`VERSION` if none exists. When present, it updates the corresponding local
entry in `uv.lock`, `Cargo.lock` or `package-lock.json`, looking at the
monorepo root first and the package folder second. pnpm workspace lockfiles
don't record a version for the importer, so no equivalent edit is needed
there. For inherited versions, dynamically computed versions, a lockfile with two
packages of the same name, or other lockfile formats that need editing, supply
your own `prepare-release` task.

To use the same scripts without remote tasks or task templates, copy
`release/tasks/release.sh` and `release/tasks/cliff.toml` from the release
into `.release-tasks/` at your monorepo root. Install git-cliff 2.14.2 and jq
on the task's `PATH`, then paste this into each package's
mise config:

```toml
[tasks.next-version]
env = { RELEASE_TASK = "next-version" }
run = 'bash "$(git rev-parse --show-toplevel)/.release-tasks/release.sh"'

[tasks.prepare-release]
env = { RELEASE_TASK = "prepare-release" }
run = 'bash "$(git rev-parse --show-toplevel)/.release-tasks/release.sh"'
```

To pin the tasks to a commit, use the release's full commit SHA as `ref` in
both URLs, in place of the tag. Renovate's mise manager doesn't update these
URLs, so change both by hand when you update the actions.

### Skipping project tools and dependencies

`release/plan` and `release/propose` run each package's tasks with plain
`mise run`, which first installs every tool in the package's config and runs
its `[deps]` providers with `auto = true`. Your release tasks may need them.
If they don't, as with the default tasks, turn both off in the jobs that run
plan and propose:

```yaml
    env:
      # Install only the tools the release tasks list in their own `tools`
      MISE_TASK_RUN_AUTO_INSTALL: "false"
      # Don't run `auto = true` deps providers. Needs mise 2026.12.16 or later
      MISE_DEPS_AUTO: "false"
```

Set `install: false` on `jdx/mise-action` in those jobs too, or it installs
the tools itself. Older mise ignores `MISE_DEPS_AUTO` and runs the providers.
Turning them off also avoids a provider that writes files Git doesn't ignore,
which makes `release/propose` fail for an unclean checkout.

### Releasing this repository

This repo uses the local actions from their committed `dist/` folders on `main`.
The `affected` and `release` projects extend the local git-cliff tasks and
publish independently as `affected-v<version>` and `release-v<version>`.
Changes to `package.json` or `pnpm-lock.yaml` belong to both histories.
The root has no release tasks and never gets a bare `v<version>` tag.

Install a GitHub App with repository Contents and Pull requests read/write
permissions. Set `RELEASE_APP_CLIENT_ID` as an Actions variable and
`RELEASE_APP_PRIVATE_KEY` as a secret of the `release` environment, which only
`main` can use. The Release workflow runs on
pushes to `main` once the variable is present. It can also be started from
`main` with the Run workflow button. It drafts merged release pull requests
and then publishes the drafts, while it plans the next proposals alongside.
Each proposal gets its own job. This repo ships its action bundles in Git and
needs no release asset build.

## Publishing releases

`release/publish` publishes the draft release for one `tag`, so call it once
per package, after that package's asset and signing jobs. Its `operation`
output is `published`, or `unchanged` when the release was published already,
so a rerun does no harm. A tag with no release fails the action. Only a root
package's release (`v<version>`) is marked as the repository's latest, so a
library's patch release is never marked the repository's latest release.
Give it a GitHub App's token too: a release published with `GITHUB_TOKEN`
starts no `release: published` workflows. It runs no mise, so its job needs
neither mise nor a checkout.

`release/publish` checks no jobs itself. Gate it in your workflow with
`needs` on the jobs that build the package's assets, and this `if`:

```yaml
if: ${{ !cancelled() && !contains(needs.*.result, 'failure') }}
```

It publishes once every job it needs has succeeded or been skipped, and
never after a failure or a cancelled run. There are three ways to lay the
jobs out per package; each starts from the `reconcile` job above.

### One job per package

Write each package's asset and publish jobs out by hand, and run them only
when `release/reconcile` lists the package:

```yaml
  attach-web-assets:
    needs: reconcile
    if: contains(fromJSON(needs.reconcile.outputs.releases).*.package, 'web')
    runs-on: ubuntu-latest
    outputs:
      tag: ${{ steps.tag.outputs.tag }}
    steps:
      - id: tag
        env:
          RELEASES: ${{ needs.reconcile.outputs.releases }}
        run: >-
          jq -r '.[] | select(.package == "web") | "tag=\(.tag)"'
          <<< "$RELEASES" >> "$GITHUB_OUTPUT"
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
        with:
          ref: ${{ steps.tag.outputs.tag }}
      - uses: jdx/mise-action@ea69a564b0fc6275e517b0f8e00bb1c5cb3cbedd  # v5.6.1
      - run: mise run //apps/web:build
      # Upload and sign the assets here

  publish-web:
    needs: [reconcile, attach-web-assets]
    if: >-
      ${{ !cancelled() && !contains(needs.*.result, 'failure')
      && contains(fromJSON(needs.reconcile.outputs.releases).*.package, 'web') }}
    runs-on: ubuntu-latest
    steps:
      - id: app-token
        uses: actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc  # v3.4.0
        with:
          client-id: ${{ vars.RELEASE_APP_CLIENT_ID }}
          private-key: ${{ secrets.RELEASE_APP_PRIVATE_KEY }}
      - uses: CallumKerson/mise-monorepo-actions/release/publish@df7e176ebd211a2938acccf4c7bb253958a1157e  # release-v0.7.0
        with:
          tag: ${{ needs.attach-web-assets.outputs.tag }}
          token: ${{ steps.app-token.outputs.token }}
```

Each package gets its own jobs, environments and secrets, and one package's
failed build holds back only its own release. The workflow grows with every
package, and a new package needs new jobs before it can be published.

### A reusable workflow per package

Put the asset and publish jobs in a reusable workflow that takes the tag, and
call it over `release/reconcile`'s output as a matrix:

```yaml
  release-package:
    needs: reconcile
    if: needs.reconcile.outputs.releases != '[]'
    strategy:
      fail-fast: false
      matrix:
        include: ${{ fromJSON(needs.reconcile.outputs.releases) }}
    uses: ./.github/workflows/release-package.yaml
    with:
      root: ${{ matrix.root }}
      tag: ${{ matrix.tag }}
    secrets: inherit
```

Inside `release-package.yaml`, the publish job `needs` the asset jobs and
uses the gate above. `mise run :build` runs the `build` task of the package in
the working directory, so the same step works for any folder, the root
package's included.

```yaml
on:
  workflow_call:
    inputs:
      root:
        type: string
        required: true
      tag:
        type: string
        required: true

jobs:
  attach-assets:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
        with:
          ref: ${{ inputs.tag }}
      - uses: jdx/mise-action@ea69a564b0fc6275e517b0f8e00bb1c5cb3cbedd  # v5.6.1
      - run: mise run :build
        working-directory: ${{ inputs.root }}
      # Upload and sign the assets here

  publish:
    needs: attach-assets
    if: ${{ !cancelled() && !contains(needs.*.result, 'failure') }}
    runs-on: ubuntu-latest
    steps:
      - id: app-token
        uses: actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc  # v3.4.0
        with:
          client-id: ${{ vars.RELEASE_APP_CLIENT_ID }}
          private-key: ${{ secrets.RELEASE_APP_PRIVATE_KEY }}
      - uses: CallumKerson/mise-monorepo-actions/release/publish@df7e176ebd211a2938acccf4c7bb253958a1157e  # release-v0.7.0
        with:
          token: ${{ steps.app-token.outputs.token }}
          tag: ${{ inputs.tag }}
```

Each matrix entry runs the whole reusable workflow, so
one package's failed build holds back only its own release, and a new package
needs no change. Every package shares the same jobs, though, so asset tasks
must have the same names in every package, or the jobs must branch on
`inputs.root`. Signing tools that rely on the workflow's identity, such as
artefact attestations, see the reusable workflow's, which matters if your
verification policy names the calling workflow.

### A plain chained matrix

Run the asset jobs and the publish jobs as two matrices over the same list:

```yaml
  attach-assets:
    needs: reconcile
    if: needs.reconcile.outputs.releases != '[]'
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        include: ${{ fromJSON(needs.reconcile.outputs.releases) }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
        with:
          ref: ${{ matrix.tag }}
      - uses: jdx/mise-action@ea69a564b0fc6275e517b0f8e00bb1c5cb3cbedd  # v5.6.1
      - run: mise run :build
        working-directory: ${{ matrix.root }}
      # Upload and sign the assets here

  publish:
    needs: [reconcile, attach-assets]
    if: >-
      ${{ !cancelled() && !contains(needs.*.result, 'failure')
      && needs.reconcile.outputs.releases != '[]' }}
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        include: ${{ fromJSON(needs.reconcile.outputs.releases) }}
    steps:
      - id: app-token
        uses: actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc  # v3.4.0
        with:
          client-id: ${{ vars.RELEASE_APP_CLIENT_ID }}
          private-key: ${{ secrets.RELEASE_APP_PRIVATE_KEY }}
      - uses: CallumKerson/mise-monorepo-actions/release/publish@df7e176ebd211a2938acccf4c7bb253958a1157e  # release-v0.7.0
        with:
          tag: ${{ matrix.tag }}
          token: ${{ steps.app-token.outputs.token }}
```

It is the shortest, and all in one file. But `needs` sees a matrix job's
result as a whole, so one package's failed build holds back every package's
release until a rerun passes. Pick it when your packages release together
anyway.

## Commenting on released pull requests

`release/comment` comments on each pull request a published release
includes, so their authors and subscribers learn which release shipped their
change. Run it from a `release: published` workflow and pass the release's
tag:

```yaml
name: Release comments

on:
  release:
    types: [published]

permissions:
  contents: read
  pull-requests: write

concurrency:
  group: release-comments-${{ github.event.release.tag_name }}
  cancel-in-progress: false

jobs:
  comment:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
      - uses: jdx/mise-action@ea69a564b0fc6275e517b0f8e00bb1c5cb3cbedd  # v5.6.1
        with:
          # Only mise itself is needed, so there's nothing to cache, and a
          # release run needn't trust the default branch's cache
          install: false
          cache: false
      - uses: CallumKerson/mise-monorepo-actions/release/comment@df7e176ebd211a2938acccf4c7bb253958a1157e  # release-v0.7.0
        with:
          tag: ${{ github.event.release.tag_name }}
          token: ${{ github.token }}
```

A release includes each merged pull request that introduced a commit since
the package's previous release that changes the package or a project it
depends on: the commits `git log <previous>..<tag> -- <paths>` lists, the
range and paths its changelog covers. Release pull requests get no comment.
The previous release is the one whose release pull request merged just
before this tag's, so a later release merging first changes nothing. A
package's first release comments on none, as that would be every pull
request in its history. A pull request that changes several packages gets a
comment from each package's release.

The action finds the pull requests through GitHub's GraphQL API, so a
shallow checkout is enough: it reads the workspace only to find the tag's
package and its paths. It needs mise, as `release/reconcile` does. Each comment
ends with a hidden marker for the tag, so a rerun skips the pull requests
that have it. The `pull-requests` output lists every pull request the
release includes, and `commented` those this run commented on, both as JSON
arrays of numbers. A tag that is no package's, or whose release is missing
or still a draft, fails the action.

`GITHUB_TOKEN` is enough here, as nothing needs to start from its comments.
Pass the same `next-version-task` and `prepare-release-task` as plan,
propose and reconcile if you renamed them.

## Retiring a stale release pull request

Reverting the last releasable change can leave an open release pull request
whose version is no longer needed. When a package's `next-version` task prints
nothing, `release/plan` omits the package and returns `[]` if no other packages
are due. Calling `release/propose` for that package directly returns
`operation: unchanged` with an empty version, pull request number and URL.
The previous pull request stays open.

On GitHub, find the open pull request from `release/<name>` into the default
branch. Check its diff against that branch, confirm the releasable change was
reverted, and confirm the package's version task produces no version from the
current default branch. Close the obsolete pull request manually.

A pending release can also cause plan to omit a package and propose to
return `unchanged`. It already has a merged pull request, and is waiting
either for `release/reconcile` to create a release or for its draft to be
published. Check the pull request and release status before treating it as
an obsolete proposal.
