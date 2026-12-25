# mise-monorepo-actions

GitHub Actions for monorepos that use [mise](https://mise.jdx.dev) tasks. They
do two jobs, and you can use either without the other:

- **Affected CI** tests only the projects a pull request affects, with one
  matrix job per project.
- **Releases** give each package its own version, changelog, release pull
  request and GitHub release.

You define the work as mise tasks. The actions decide which tasks to run, and
handle the GitHub side.

## Actions

| Action | What it does |
| --- | --- |
| [`affected`](docs/affected.md) | Plans a job matrix of the affected projects |
| [`release/plan`](docs/releasing.md) | Lists the packages with something to release |
| [`release/propose`](docs/releasing.md) | Opens or updates one package's release pull request |
| [`release/reconcile`](docs/releasing.md) | Tags merged release pull requests and drafts their releases |
| [`release/publish`](docs/publishing.md) | Publishes one draft release |
| [`release/comment`](docs/release-comments.md) | Comments on the pull requests a release includes |

## Requirements

- A [mise monorepo](https://mise.jdx.dev/tasks/monorepo.html): a root mise
  config with `monorepo_root = true`, `config_roots` that cover your projects,
  and mise's `experimental` setting on.
- mise 2026.12.8 or later on `PATH`, for every action except `release/publish`.
  `jdx/mise-action` installs the latest by default.

## Quick start

To test only what a pull request affects, give each project a `test` task and
plan the matrix:

```yaml
- uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
  with:
    fetch-depth: 0
- uses: jdx/mise-action@ea69a564b0fc6275e517b0f8e00bb1c5cb3cbedd  # v5.6.1
- id: plan
  uses: CallumKerson/mise-monorepo-actions/affected@8fedb8192929d94dcf99c4dc42be12f0e5eb8e91  # affected-v0.3.0
  with:
    tasks: test
```

A second job runs the matrix. Copy the full workflow from
[Affected CI](docs/affected.md#workflow).

To release packages, copy the workflow from
[Releasing](docs/releasing.md#workflow), then add the
[default release tasks](docs/release-tasks.md) to each package.

## Documentation

CI:

- [Affected CI](docs/affected.md): the workflow, how projects are selected, and
  the options

Releases:

- [Releasing](docs/releasing.md): how releases work, which actions you need, and
  the workflow
- [Publishing with assets](docs/publishing.md): three ways to build and attach
  files before a release is published
- [Release comments](docs/release-comments.md): tell pull request authors which
  release has their change
- [Troubleshooting releases](docs/troubleshooting.md): failed, stuck and stale
  releases

Release tasks:

- [Default release tasks](docs/release-tasks.md): set up the git-cliff task
  templates
- [`next-version`](docs/next-version.md): how the default picks a version, and
  how to customise it
- [`prepare-release`](docs/prepare-release.md): what the default writes, and how
  to customise it
- [Custom release tasks](docs/custom-release-tasks.md): write your own instead

## Versions

`affected` and the release actions are versioned separately, as
`affected-v<version>` and `release-v<version>`. Pin each action to the full
commit SHA of a
[release](https://github.com/CallumKerson/mise-monorepo-actions/releases), with
its tag as a comment, as the examples do. The examples always use the latest
releases.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).
