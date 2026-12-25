# Contributing

## Layout

`affected/` and `release/` are the two released packages. Both use the code in
`shared/`. Keep changes specific to one package, and their tests, in its own
folder.

GitHub runs the bundles committed in each package's `dist/`. The pre-commit hook
rebuilds them, or run `mise run build`. Never edit them by hand.

## Tests

| Command | What it runs |
| --- | --- |
| `mise run test` | Everything |
| `mise run test:affected` | Projects affected since `origin/main` |
| `mise run //release:verify` | One project: `affected`, `release` or `shared` |

## CI

CI plans its jobs with this repository's own `affected` action. A change to a
package runs that package, a change to `shared/` runs all three projects, and a
root file change runs those and lints every file. Each project runs on the latest
mise and on the oldest supported one. The required check is `ci`.

## Documentation

The examples in `README.md` and `docs/` pin the latest releases. Renovate updates
them, and the `doc_pins` lint step checks that each action, input and task script
exists in the release its example pins. Until an input is released, describe it
in prose and leave it out of the examples.

## Releases

The release workflow uses this repository's own actions, straight from `main`.
Release pull requests merge themselves once CI passes. To hold one, turn off its
auto-merge.

`affected` and `release` have separate versions. Both count changes to
`package.json` and `pnpm-lock.yaml` as their own. The root isn't a package, so
there is never a bare `v<version>` tag.

The workflow needs a [GitHub App](docs/releasing.md#set-up-a-github-app). Its
private key is a secret of the `release` environment, which only `main` can use.
