# Custom release tasks

You can write either release task yourself, in any language. This page is the
contract the actions expect. If you only want to adjust the defaults, see
[`next-version`](next-version.md#customise-it) and
[`prepare-release`](prepare-release.md#customise-it).

## Example

This package has a single number as its version, and releases whenever a file it
depends on changes. It needs tags, so check out with `fetch-depth: 0`:

```toml
[tasks.next-version]
run = '''
cd "$(git rev-parse --show-toplevel)"
last=$(git tag --sort=-creatordate | grep -E "$RELEASE_TAG_PATTERN" | head -n 1)
if [ -z "$last" ]; then
  echo 1
elif ! git diff --quiet "$last" HEAD -- $RELEASE_PATHS; then
  echo $((${last##*-v} + 1))
fi
'''

[tasks.prepare-release]
run = '''
echo "$RELEASE_VERSION" > VERSION
echo "Release $RELEASE_VERSION"
'''
```

## What each task must do

`next-version`:

- Print the next version to stdout, or nothing if there is nothing to release.
- Change no files.

`prepare-release`:

- Edit whatever files the release needs, anywhere in the repository.
- Print the release notes to stdout. They become the pull request's body.

Both run in the package's folder. Send logs to stderr, as stdout is the result.

`release/plan` and `release/propose` each run `next-version`. Only
`release/propose` runs `prepare-release`. `release/reconcile` and
`release/comment` look for the tasks to find your packages, but run neither.

## Environment

| Variable | Value |
| --- | --- |
| `RELEASE_NAME` | The package's folder name, or the repository's name for the root package |
| `RELEASE_TAG_PATTERN` | A regular expression that matches the start of this package's tags |
| `RELEASE_PATHS` | The folders of the package and everything it depends on, relative to the repository root. Only `.` for the root package |
| `RELEASE_VERSION` | The version `next-version` printed. `prepare-release` only |
| `RELEASE_TAG` | The release's tag, such as `web-v1.2.0`. `prepare-release` only |
| `RELEASE_URL` | The release's page, which works once it is published. `prepare-release` only |

The `paths-format` input of `release/plan` and `release/propose` sets how
`RELEASE_PATHS` is written:

| `paths-format` | `RELEASE_PATHS` |
| --- | --- |
| `space` (default) | `libs/core shared` |
| `comma` | `libs/core,shared` |
| `newline` | One path per line |
| `json` | `["libs/core","shared"]` |

## Versions

Any format works, such as `1.2.3`, `1.2.3-rc.1`, `2026.12` or `5`, as long as the
version:

- is one line with no whitespace
- starts with a digit. The actions add the `v`
- makes a valid [Git tag](https://git-scm.com/docs/git-check-ref-format), which
  rules out `1..2` and `1.2.lock`

The actions fail on anything else before they change anything on GitHub.

## Files

`release/propose` commits every change `prepare-release` leaves in the checkout,
apart from files Git ignores. Two limits apply:

- The checkout must be clean before each task runs, so `next-version` and your
  setup steps must leave no changes behind.
- Changes must be to regular files. Symlinks, executable files and mode changes
  make the action fail.

To run the tasks without installing the package's tools first, see
[Skip tools and dependencies](release-tasks.md#skip-tools-and-dependencies).
