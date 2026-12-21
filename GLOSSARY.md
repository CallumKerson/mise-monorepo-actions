# mise-monorepo-actions

GitHub Actions that plan CI and release packages for monorepos whose projects
are mise projects with mise tasks.

## Language

### CI

**Gate task**:
The task that is a project's whole CI check, composed with `depends`. Every
project needs one, unless a project with one depends on it or it is a
`custom:` project; the `affected` coverage check enforces this, and can be
turned off. A folder that is no project can hold one too.

**Extra task**:
A task named after the gate task in `affected`'s `tasks` input, such as
`artefacts`. A matrix entry runs it with the gate task when its folder defines
it; a folder with only extra tasks gets no entry.

**Project key**:
A matrix entry's folder with `/` as `:`, such as `apps:web`, safe as one
segment of a cache key.

**Full run**:
A plan that selects every project, and every folder with a selected task, as
if every file had changed.

**Event's changes**:
The files a pull request or push itself changed, as opposed to everything a
full run checks.

### Releases

**Package**:
A project that defines the `next-version` task, and so is released; an app or
a library.
_Avoid_: App

**Root package**:
A package that is the repo's root project. It is named after the repository and
tagged `v<version>`.

**Release pull request**:
The one open pull request per package, on `release/<name>`, that records its
next version and whatever files `prepare-release` changes. Merging it releases
the package.

**Draft release**:
A release that `release/reconcile` creates and `release/publish` publishes only
once the caller's jobs for it pass.

**Pending release**:
A package's latest merged release pull request whose tag has no published
release yet: either no release or a draft. `release/plan` and
`release/propose` skip its package, so a package releases one version at a
time.
