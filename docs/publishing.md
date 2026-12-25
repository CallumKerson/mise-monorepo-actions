# Publishing with assets

`release/reconcile` leaves each release as a draft, so you can build and attach
files before anyone sees it. `release/publish` then publishes the draft for one
tag. If your releases have no assets, use the `publish` job in
[Releasing](releasing.md#workflow) instead.

## Choose a layout

| Layout | Choose it when |
| --- | --- |
| [Reusable workflow](#reusable-workflow) | Packages build the same way. The best default |
| [Jobs per package](#jobs-per-package) | Packages need different steps, secrets or environments |
| [Chained matrix](#chained-matrix) | Packages release together, and you want one short file |

With the first two, a failed build holds back only its own package. With a
chained matrix, it holds back every package.

Each layout replaces the `publish` job in the
[release workflow](releasing.md#workflow), and uses the `reconcile` job there.

## Wait for the asset jobs

`release/publish` doesn't check your other jobs. List them in `needs`, and use
this condition so that a failed or cancelled build is never published:

```yaml
if: ${{ !cancelled() && !contains(needs.*.result, 'failure') }}
```

Jobs that were skipped don't stop it.

## Reusable workflow

Call one workflow for each release:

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

`release-package.yaml` builds, then publishes:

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
      - uses: CallumKerson/mise-monorepo-actions/release/publish@2c63d860f2c0f933f458a551508981fa4a52f2eb  # release-v0.8.0
        with:
          tag: ${{ inputs.tag }}
          token: ${{ steps.app-token.outputs.token }}
```

`mise run :build` runs the `build` task of the package in the working directory,
so every package needs a task of that name. New packages need no workflow
changes.

If you sign assets with the workflow's identity, such as with artefact
attestations, the identity is the reusable workflow's. Name that one in your
verification policy.

## Jobs per package

Write each package's jobs out, and run them only when that package has a
release:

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
      - uses: CallumKerson/mise-monorepo-actions/release/publish@2c63d860f2c0f933f458a551508981fa4a52f2eb  # release-v0.8.0
        with:
          tag: ${{ needs.attach-web-assets.outputs.tag }}
          token: ${{ steps.app-token.outputs.token }}
```

The workflow grows with every package, and a new package isn't published until
you add its jobs.

## Chained matrix

Run two matrices over the same list:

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
      - uses: CallumKerson/mise-monorepo-actions/release/publish@2c63d860f2c0f933f458a551508981fa4a52f2eb  # release-v0.8.0
        with:
          tag: ${{ matrix.tag }}
          token: ${{ steps.app-token.outputs.token }}
```

`needs` sees one result for the whole matrix, which is why one failed build
stops every release until a rerun passes.

## What `release/publish` does

- It needs no checkout and no mise.
- It fails if the tag has no release, and sets `operation: unchanged` if the
  release is published already, so reruns are safe.
- Only the root package's release is marked as the repository's latest.
- Use a GitHub App's token, or `release: published` workflows won't start.
