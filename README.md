# mise-monorepo-actions

GitHub Actions for monorepos that use [mise](https://mise.jdx.dev) tasks and
its `--affected` project graph.

Work in progress: nothing here is ready to use yet.

## Release pull requests

`release/plan` lists the packages with something to release, and
`release/prepare` opens one package's release pull request, so run it over
that list as a matrix: one job per package, so a failure in one doesn't stop
the others.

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

Pull requests and pushes made with the workflow's own `GITHUB_TOKEN` start no
workflows, so give both actions a GitHub App's token: then the release pull
request runs your CI. The App needs read and write access to contents and pull
requests.

```yaml
on:
  push:
    branches: [main]

jobs:
  plan:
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
