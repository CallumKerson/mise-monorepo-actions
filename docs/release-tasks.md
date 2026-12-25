# Default release tasks

Every package needs two mise tasks: `next-version` prints the version to
release, and `prepare-release` writes the changelog and version. This repository
ships a default for each, built on [git-cliff](https://git-cliff.org).

## When to use them

Use the defaults if you write
[conventional commits](https://www.conventionalcommits.org) and use SemVer. You
can [adjust the version rules](next-version.md#customise-it) and
[what gets written](prepare-release.md#customise-it).

[Write your own tasks](custom-release-tasks.md) if you don't use conventional
commits, or already have a release tool. You can also replace just one of the
two.

## Set up

1. Add the templates to your root mise config. Task templates are experimental
   in mise, so they need the setting:

   ```toml
   [settings]
   experimental = true

   [task_templates.release-next-version]
   file = "git::https://github.com/CallumKerson/mise-monorepo-actions.git//release/tasks/release.sh?ref=release-v0.8.0"
   tools = { git-cliff = "2.14.2" }
   env = { RELEASE_TASK = "next-version" }

   [task_templates.release-prepare]
   file = "git::https://github.com/CallumKerson/mise-monorepo-actions.git//release/tasks/release.sh?ref=release-v0.8.0"
   tools = { git-cliff = "2.14.2" }
   env = { RELEASE_TASK = "prepare-release" }
   ```

1. Use them in each package's mise config:

   ```toml
   [tasks]
   next-version = { extends = "release-next-version" }
   prepare-release = { extends = "release-prepare" }
   ```

The tasks need Bash and jq, which GitHub's runners have, and a checkout with
`fetch-depth: 0`.

Renovate doesn't update the `ref` in these URLs, so change both when you update
the actions. You can use a release's commit SHA in place of its tag.

## Settings

Set these in a package's `[env]`, not on one task, so that both tasks agree.
Set them in the root config's `[env]` to cover every package.

| Variable | What it does |
| --- | --- |
| `RELEASE_EXTRA_PATHS` | More paths whose commits count as this package's, relative to the repository root. Space-separated, or a JSON array |
| `RELEASE_CLIFF_CONFIG` | Your own git-cliff config, relative to the package folder or absolute |

A package's own folder and those of the projects it depends on always count. If
any of those paths contains a space, set `paths-format: json` on `release/plan`
and `release/propose`. The default tasks can't read `paths-format: comma`.

## Skip tools and dependencies

mise installs a package's tools, and runs its `auto = true` `[deps]` providers,
before it runs a task. The default tasks need neither. To save the time, set
this on the `plan` and `propose` jobs:

```yaml
env:
  MISE_TASK_RUN_AUTO_INSTALL: "false"  # install only the task's own tools
  MISE_DEPS_AUTO: "false"  # needs mise 2026.12.16 or later
```

Set `install: false` on `jdx/mise-action` in those jobs too.

This also helps if a provider writes files that Git doesn't ignore, which makes
`release/propose` fail because the checkout isn't clean.

## Without remote templates

To avoid fetching the script, or using an experimental feature, copy
[`release.sh`](../release/tasks/release.sh) and
[`cliff.toml`](../release/tasks/cliff.toml) from a release into `.release-tasks/`
at your repository root. Add git-cliff to your mise tools, then give each package
these tasks:

```toml
[tasks.next-version]
env = { RELEASE_TASK = "next-version" }
run = 'bash "$(git rev-parse --show-toplevel)/.release-tasks/release.sh"'

[tasks.prepare-release]
env = { RELEASE_TASK = "prepare-release" }
run = 'bash "$(git rev-parse --show-toplevel)/.release-tasks/release.sh"'
```
