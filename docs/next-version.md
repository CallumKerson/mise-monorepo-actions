# The default `next-version` task

This task reads the package's commits since its last release and prints the next
version, or nothing if there is nothing to release. It changes no files. See
[Default release tasks](release-tasks.md#set-up) to set it up.

## How it picks a version

The first release is `0.1.0`. After that:

| Commits include | From `0.x` | From `1.0.0` |
| --- | --- | --- |
| A breaking change, such as `feat!` | Minor | Major |
| `feat` | Minor | Minor |
| `fix`, `perf` or `revert` | Patch | Patch |
| Only other types | No release | No release |

It never moves a package from `0.x` to `1.0.0` by itself.
[You decide when](#release-100).

Two types are easy to miss:

- **Dependency updates** release only as `fix(deps)`, not `build(deps)` or
  `chore(deps)`. Renovate's `config:recommended` uses `fix(deps)` for production
  dependencies. For others you ship, set `semanticCommitType` to `fix` in a
  `packageRules` entry.
- **Reverts** need the `revert:` type. Git's default `Revert "..."` message isn't
  a conventional commit, so it is ignored.

## Customise it

### Count commits outside the package

For a package that also ships files from `schemas/`:

```toml
[env]
RELEASE_EXTRA_PATHS = "schemas"
```

If the files belong to another project, make the package depend on that project
instead. mise then tests them together too.

### Change which commits release

1. Copy [`cliff.toml`](../release/tasks/cliff.toml) from the release you pin to
   `.config/cliff.toml`.

1. Edit its `commit_parsers`. For example, add this line before the `^feat` one
   to release `build(deps)` commits too:

   ```toml
   { message = '^build\(deps\)', group = "<!-- 5 -->Dependencies" },
   ```

1. Point every package at it from the root mise config:

   ```toml
   [env]
   RELEASE_CLIFF_CONFIG = "{{config_root}}/.config/cliff.toml"
   ```

The first matching parser wins, and commits that match none release nothing. The
number in the `group` comment sets the order of the changelog's sections.

The same file's `[bump]` table sets the first version, with `initial_tag`, and
the [version rules](https://git-cliff.org/docs/configuration/bump).

### Release 1.0.0

Keep the default under another name, and wrap it:

```toml
[tasks.default-next-version]
extends = "release-next-version"

[tasks.next-version]
run = '''
version=$(mise run --quiet :default-next-version)
if [ -n "$version" ] && ! git rev-parse --quiet --verify refs/tags/web-v1.0.0 >/dev/null; then
  version=1.0.0
fi
echo "$version"
'''
```

Once `web-v1.0.0` exists the default takes over, so you can remove the wrapper
whenever you like.

### Use calendar versions

The same wrapper can keep the default's decision to release, but print a date:

```toml
[tasks.default-next-version]
extends = "release-next-version"

[tasks.next-version]
run = '''
version=$(mise run --quiet :default-next-version)
if [ -n "$version" ]; then
  date -u +%Y.%-m.%-d
fi
'''
```

This allows one release per package each day. The default `prepare-release` needs
three numbers, as here. For other formats, replace that task too.

### Replace it

A replacement must follow the
[release task contract](custom-release-tasks.md). The default `prepare-release`
fails when it finds no releasable commits, so if you keep it, print a version
only when there are some, as the wrappers above do.
