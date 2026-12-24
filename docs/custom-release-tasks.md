# Custom release tasks

Define the tasks in each package's mise config. This minimal example proposes
`1.2.3` every time it runs. In a real version task, print nothing when the
package has no releasable changes.

```toml
[tasks.next-version]
run = "printf '%s\\n' 1.2.3"

[tasks.prepare-release]
run = '''
printf '%s\n' "$RELEASE_VERSION" > VERSION
printf 'Release %s\n' "$RELEASE_TAG"
'''
```

Plan and propose independently invoke `next-version` from the package's own
folder, unless the package has a pending release. Only propose runs
`prepare-release`. Reconcile discovers packages by the two task names and runs
neither task. If you rename either task, set the same name in plan, propose
and reconcile.

| Variable | `next-version` | `prepare-release` |
| --- | --- | --- |
| `RELEASE_NAME` | Package's folder name, or the repository name for a root package | Same |
| `RELEASE_TAG_PATTERN` | Pattern to select this package's existing tags | Same |
| `RELEASE_PATHS` | Package and transitive dependency paths relative to the repository root | Same |
| `RELEASE_VERSION` | | Version printed by `next-version` |
| `RELEASE_TAG` | | `<name>-v<version>` or `v<version>` for the root |
| `RELEASE_URL` | | Release page URL for the tag |

For a package in `libs/core` that depends on `shared`, `paths-format: space`
(the default) gives `libs/core shared`. Use `comma` for `libs/core,shared`,
`newline` for one path per line, or `json` for `["libs/core","shared"]`.
Prefer JSON when paths can contain the chosen separator. The root package
sees only `.` (or `["."]` in JSON), which covers the whole checkout.

Both tasks have their stdout trimmed. Print a bare version such as `1.2.3`
from `next-version`, and send logs from either task to stderr. Propose
puts the version into a pull request title such as
`chore(release): core v1.2.3`. See [#42][version-validation] for the remaining
validation work. The writing task's stdout becomes the pull request body.

Both tasks run with plain `mise run`, so your mise settings decide whether the
package's tools are installed and its `auto = true` deps providers run first.
To skip them, see [Skipping project tools and
dependencies](../README.md#skipping-project-tools-and-dependencies).

Keep `next-version` read-only. Propose checks that the checkout is clean
before both tasks and that its commit matches the default branch head before
preparing the release. Only `prepare-release` should edit files. The signed
commit includes staged and unstaged edits and deletions, and non-ignored new
files anywhere in the checkout. It can add or edit regular non-executable
files and delete files. Symlinks and mode changes fail before writing to
GitHub.

[version-validation]: https://github.com/CallumKerson/mise-monorepo-actions/issues/42
