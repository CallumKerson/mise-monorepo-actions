# Releasing

The release actions give each package in the monorepo its own version, tag,
changelog and GitHub release. Merging a package's release pull request releases
it.

## How it works

1. You merge changes to the default branch.
1. `release/plan` runs each package's `next-version` task, and lists the packages
   that have a version to release.
1. `release/propose` runs one package's `prepare-release` task, and opens its
   release pull request with the files that task changed.
1. Later merges update that pull request. You merge it when you want to release.
1. `release/reconcile` tags the merge commit and drafts a GitHub release.
1. Your own jobs build and attach any assets.
1. `release/publish` publishes the draft.

## Which parts you need

| Part | Needed? |
| --- | --- |
| `plan`, `propose`, `reconcile` and `publish` | Yes. They work as a set |
| [Asset jobs](publishing.md) | Only if releases have files attached |
| [`release/comment`](release-comments.md) | Optional, and works on its own |
| [Default release tasks](release-tasks.md) | Optional. You can [write your own](custom-release-tasks.md) |

These actions may not suit you if:

- All your packages share one version. Make only the root project a package, or
  use a single-package release tool.
- You want to release straight from a push, with no pull request. The nearest
  option is [auto-merge](#merge-release-pull-requests-automatically).
- You need several releases of one package in progress at once, such as
  maintenance branches. Releases come only from the default branch, one at a
  time per package.

## Packages

A package is any project that defines a `next-version` task. It must define
`prepare-release` too. The [default release tasks](release-tasks.md) are the
quickest way to add both.

| | A project in a folder | The root project |
| --- | --- | --- |
| Name | The folder's last part: `web` for `apps/web` | The repository's name |
| Tag | `web-v1.2.0` | `v1.2.0` |
| Release branch | `release/web` | `release/<repository>` |
| Pull request title | `chore(release): web v1.2.0` | `chore(release): v1.2.0` |

The actions fail if two packages' tags could be confused: when they share a
name, when one is called something like `v2`, or when one is `web` and another
`web-v2`. Rename a folder to fix it. Old tags aren't checked, so avoid reusing a
retired package's name.

If your tasks have other names, pass the same `next-version-task` and
`prepare-release-task` to `plan`, `propose`, `reconcile` and `comment`.

## Set up a GitHub App

`reconcile`, `propose` and `publish` should use a GitHub App's token. GitHub
starts no workflows for what `GITHUB_TOKEN` does, so with that token your CI
wouldn't run on release pull requests, and nothing could react to tags or
published releases.

1. Create a GitHub App with read and write access to **Contents** and **Pull
   requests**, and install it on the repository.
1. Save its client ID as the Actions variable `RELEASE_APP_CLIENT_ID`.
1. Save its private key as the secret `RELEASE_APP_PRIVATE_KEY`.

## Workflow

This releases packages that have no assets. If yours do, replace the `publish`
job with a layout from [Publishing with assets](publishing.md).

```yaml
name: Release
on:
  push:
    branches: [main]
permissions:
  contents: read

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
        with:
          install: false  # finding the packages needs only mise itself
      - id: reconcile
        uses: CallumKerson/mise-monorepo-actions/release/reconcile@2c63d860f2c0f933f458a551508981fa4a52f2eb  # release-v0.8.0
        with:
          token: ${{ steps.app-token.outputs.token }}

  publish:
    needs: reconcile
    if: needs.reconcile.outputs.releases != '[]'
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
      - uses: CallumKerson/mise-monorepo-actions/release/publish@2c63d860f2c0f933f458a551508981fa4a52f2eb  # release-v0.8.0
        with:
          tag: ${{ matrix.tag }}
          token: ${{ steps.app-token.outputs.token }}

  plan:
    runs-on: ubuntu-latest
    permissions:
      contents: write  # GitHub hides draft releases from read-only tokens
      pull-requests: read
    outputs:
      releases: ${{ steps.plan.outputs.releases }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
        with:
          fetch-depth: 0  # the default tasks read the history and tags
      - uses: jdx/mise-action@ea69a564b0fc6275e517b0f8e00bb1c5cb3cbedd  # v5.6.1
      - id: plan
        uses: CallumKerson/mise-monorepo-actions/release/plan@2c63d860f2c0f933f458a551508981fa4a52f2eb  # release-v0.8.0
        with:
          token: ${{ github.token }}

  propose:
    needs: plan
    if: needs.plan.outputs.releases != '[]'
    runs-on: ubuntu-latest
    # One run at a time may write a package's release pull request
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
      - uses: CallumKerson/mise-monorepo-actions/release/propose@2c63d860f2c0f933f458a551508981fa4a52f2eb  # release-v0.8.0
        with:
          package: ${{ matrix.package }}
          token: ${{ steps.app-token.outputs.token }}
```

`plan` doesn't wait for `reconcile`, because it leaves out any package whose last
release isn't published yet.

If your release tasks don't need the package's tools or dependencies, you can
[skip installing them](release-tasks.md#skip-tools-and-dependencies).

This repository's own [release workflow](../.github/workflows/release.yaml) also
sets timeouts, limits each token's permissions and keeps the App's key in a
protected environment.

Each action's inputs and outputs are in its `action.yml`:
[`plan`](../release/plan/action.yml), [`propose`](../release/propose/action.yml),
[`reconcile`](../release/reconcile/action.yml) and
[`publish`](../release/publish/action.yml).

## Release pull requests

Each package has at most one open release pull request, on `release/<name>`.
Its body becomes the release notes.

`release/propose` keeps it current. When the version, notes or files change, it
resets the branch to the default branch's head and commits again, so **your own
commits on a release branch don't survive an update**. It also refreshes a pull
request that is only behind the default branch, if a ruleset requires branches
to be up to date. It can't see that setting in classic branch protection.

GitHub signs the commits, as they are made through its API.

`release/propose` warns and sets `operation: skipped` when it can't safely
write. The next push tries again. This happens when:

- the default branch has moved on since the checkout
- the pull request is in a merge queue
- GitHub refuses to reset the branch, for example because of a ruleset

## Merge release pull requests automatically

Set `auto-merge` on `release/propose` to release without merging by hand:

| Value | Merge method |
| --- | --- |
| `auto` | The first of merge, squash and rebase that the repository and its rulesets allow |
| `merge`, `squash` or `rebase` | That one. Name it if classic branch protection rules out merge commits, which `auto` can't see |

The repository must allow auto-merge, and must require at least one check or
review. With a merge queue neither is needed, and the queue decides the method.
If GitHub refuses, the action warns and leaves the pull request open.

Auto-merge is turned on only as a pull request opens. To hold one release, turn
it off on that pull request, and it stays off.
