# mise-monorepo-actions

GitHub Actions for monorepos that use [mise](https://mise.jdx.dev) tasks and
its `--affected` project graph.

Work in progress: nothing here is ready to use yet.

## Releases

`release/draft` tags each merged release pull request and drafts its
release, `release/plan` lists the packages with something to release, and
`release/prepare` opens one package's release pull request, so run it over
that list as a matrix: one job per package, so a failure in one doesn't stop
the others. Run `release/draft` first, in the same workflow, so that
`release/plan` sees the drafts it made.

`release/draft` checks every package on every run. For each package's latest
merged release pull request, found through the API so any merge method works,
it creates the tag `<name>-v<version>` (`v<version>` for the root package) at
the pull request's merge commit, then a draft release titled
`<name> v<version>` (`v<version>`) with the pull request's body as its
notes. A tag that is already at the merge commit is reused; one at another
commit fails the action, as does a title that no longer reads as a release.
It checks the tag of a draft made before too, and recreates a missing one.
Its `releases` output lists each draft as `{package, version, tag, sha, url}`,
drafts from earlier runs included, so your asset jobs can build from each tag
and a rerun can finish a half-done release.

`release/draft` finds the packages as `release/plan` and `release/prepare`
do: every project that defines the `next-version` task is a package, and must
define `prepare-release` too. If you rename those tasks, pass the same
`next-version-task` and `prepare-release-task` inputs to all three. Draft
reads them only to find the packages; it runs neither.

`release/prepare` runs the package's `next-version` task, then its
`prepare-release` task with `RELEASE_VERSION`, `RELEASE_TAG` and `RELEASE_URL`
set, and commits the files that task changed to `release/<name>` through the
API, so GitHub signs the commit. The pull request is titled
`chore(release): <name> v<version>`, or `chore(release): v<version>` for the
root package, and its body is whatever `prepare-release` prints. When the
checkout is no longer the default branch's head, it skips the package with a
warning, as the run for the newer push prepares it.

Each package has at most one release pull request. When one is open and its
title, body or files no longer match, `release/prepare` resets
`release/<name>` to the default branch's head, commits again and updates the
title and body, even when the version changed. It leaves a pull request in a
merge queue alone, and skips one whose branch GitHub refuses to reset, such
as under a ruleset, each with a warning: the next push to the default branch
retries it.

Pull requests, pushes and tags made with the workflow's own `GITHUB_TOKEN`
start no workflows, so give `release/draft` and `release/prepare` a GitHub
App's token: then the release pull request runs your CI, and each tag starts
any workflow that runs on tags. The App needs read and write access to contents
and pull requests.

```yaml
on:
  push:
    branches: [main]

jobs:
  draft:
    runs-on: ubuntu-latest
    outputs:
      releases: ${{ steps.draft.outputs.releases }}
    steps:
      - id: app-token
        uses: actions/create-github-app-token@v3
        with:
          client-id: ${{ vars.RELEASE_APP_CLIENT_ID }}
          private-key: ${{ secrets.RELEASE_APP_PRIVATE_KEY }}
      - uses: actions/checkout@v7
      - uses: jdx/mise-action@v5
      - id: draft
        uses: CallumKerson/mise-monorepo-actions/release/draft@release-v1
        with:
          token: ${{ steps.app-token.outputs.token }}

  plan:
    needs: draft
    runs-on: ubuntu-latest
    outputs:
      releases: ${{ steps.plan.outputs.releases }}
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: jdx/mise-action@v5
      - id: plan
        uses: CallumKerson/mise-monorepo-actions/release/plan@release-v1
        with:
          token: ${{ github.token }}

  prepare:
    needs: plan
    if: needs.plan.outputs.releases != '[]'
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        include: ${{ fromJSON(needs.plan.outputs.releases) }}
    steps:
      - id: app-token
        uses: actions/create-github-app-token@v3
        with:
          client-id: ${{ vars.RELEASE_APP_CLIENT_ID }}
          private-key: ${{ secrets.RELEASE_APP_PRIVATE_KEY }}
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: jdx/mise-action@v5
      - uses: CallumKerson/mise-monorepo-actions/release/prepare@release-v1
        with:
          package: ${{ matrix.package }}
          token: ${{ steps.app-token.outputs.token }}
```

Its outputs are the `version`, the `pull-request-number` and
`pull-request-url`, and the `operation`: `created`, `updated`, `unchanged` or
`skipped`. The `version` is the proposed version, also when the `operation` is
`skipped`.
