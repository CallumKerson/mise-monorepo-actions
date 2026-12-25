# The default `prepare-release` task

This task writes a package's changelog and version, and prints the release notes.
`release/propose` runs it with the version from `next-version`, and commits the
files it changed. See [Default release tasks](release-tasks.md#set-up) to set it
up.

## What it writes

### The version

It updates the first of these that the package has:

| Manifest | Lockfile it also updates |
| --- | --- |
| `pyproject.toml` | `uv.lock` |
| `Cargo.toml` | `Cargo.lock` |
| `package.json` | `package-lock.json` |
| None of them | None. It writes a `VERSION` file |

It looks for the lockfile in the repository root, then in the package. pnpm's
lockfile doesn't record package versions, so it needs no change.

### The changelog and notes

It adds the release to the top of the package's `CHANGELOG.md`, and prints the
same entries as the notes. They become the pull request's body, then the GitHub
release's.

Entries are grouped in this order: breaking changes, features, fixes,
performance, reverts and dependencies. A scope is shown in bold, so
`fix(parser): read tabs` becomes `**parser:** read tabs`. The package's own name
and `deps` are left out as scopes.

Only the changelog has a version heading and links to pull requests. GitHub
shows the version and adds the links itself in the notes.

## Customise it

### Update another file

Keep the default under another name, and add steps after it. This one also sets
the version in a Helm chart:

```toml
[tasks.default-prepare-release]
extends = "release-prepare"

[tasks.prepare-release]
run = '''
mise run --quiet :default-prepare-release
sed -i "s/^version: .*/version: $RELEASE_VERSION/" Chart.yaml
'''
```

Everything the task prints to stdout ends up in the release notes, so send other
output to stderr with `>&2`.

### Add to the release notes

Use that to add a footer:

```toml
[tasks.default-prepare-release]
extends = "release-prepare"

[tasks.prepare-release]
run = '''
mise run --quiet :default-prepare-release
printf '\nInstall it with `npm install @acme/web@%s`.\n' "$RELEASE_VERSION"
'''
```

The footer goes in the notes, not in `CHANGELOG.md`.

### Change how entries look

Edit the `body` template in your own git-cliff config.
[Change which commits release](next-version.md#change-which-commits-release)
shows how to set one up, and git-cliff documents
[the template syntax](https://git-cliff.org/docs/templating/syntax).

The task renders the template twice, with `RELEASE_OUTPUT` set to `changelog` and
then `notes`. Read it to make the two differ:

```jinja
{% if get_env(name="RELEASE_OUTPUT", default="changelog") == "changelog" %}
## {{ version }}
{% endif %}
```

A template that ignores it gives the same text for both.

### Replace it

[Write your own](custom-release-tasks.md) if the package has:

- a version that isn't written in the manifest, such as one inherited from a
  Cargo workspace or computed at build time
- a version that isn't in the form `1.2.3`, with an optional suffix
- a lockfile, other than those above, that records the package's version
- a `uv.lock` or `Cargo.lock` with two packages of the same name
