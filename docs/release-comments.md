# Release comments

`release/comment` comments on every pull request in a published release, so its
author and subscribers learn which version has their change.

It is optional. Leave it out if the comments would be noise, for example when
you release on every merge.

## Workflow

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
          install: false  # only mise itself is needed
          cache: false
      - uses: CallumKerson/mise-monorepo-actions/release/comment@2c63d860f2c0f933f458a551508981fa4a52f2eb  # release-v0.8.0
        with:
          tag: ${{ github.event.release.tag_name }}
          token: ${{ github.token }}
```

`GITHUB_TOKEN` is enough here. The release itself must be published with a
GitHub App's token, though, or this workflow never starts.

## Which pull requests get a comment

Those with a commit since the package's previous release that changed the
package, or a project it depends on.

- A pull request that changed several packages gets a comment for each one's
  release.
- Release pull requests get none.
- A package's first release comments on nothing, as it would cover the whole
  history.

Reruns skip pull requests that have the comment already. The action fails if the
tag belongs to no package, or its release isn't published.

[`release/comment/action.yml`](../release/comment/action.yml) lists the inputs
and outputs. If you renamed your release tasks, pass their names here too.
