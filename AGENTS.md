# mise-monorepo-actions

GitHub Actions for monorepos that use mise tasks.

- Run `mise run test` before committing. It type checks, then runs the
  vitest suite against real git and mise.
- hk runs the linters on staged files before each commit, plus a
  conventional commit check on the message. Linter configs live in
  `.config/`, apart from arbitre's, `.github/arbitre.yaml`. It runs the
  pedantic profile over the workflows and fails on any finding.
- Tools, pnpm included, come from mise (`.config/mise.toml`); mise runs
  `pnpm install` before tasks when `package.json` or `pnpm-lock.yaml`
  change. Add dependencies with `pnpm add`.

## Layout

The mise monorepo has two release packages and a shared library. The
root Node project owns only the toolchain.

- `affected/`: the `affected` action, its `action.yml` and its own source.
- `release/`: the release actions, each under its own folder.
- `shared/`: code shared by both, such as the Workspace module. Both packages
  depend on it, so a change here releases both.

GitHub runs the committed bundles, never the source. `tsdown.config.ts`
builds each package into its own `dist/`, with a named entry per action
(`affected/dist/affected.js`, `release/dist/plan.js`), and each `action.yml`
points at its entry. hk's `dist` step rebuilds and stages both on every
commit, and its check fails when either isn't a fresh build, so don't edit
them by hand. `mise run build` rebuilds them. Renovate can't run the build, so
`.github/workflows/rebuild-dist.yaml` does it on `renovate/*` pull requests and
pushes the result as a GitHub App of its own, which can only write this
repository's contents, as pull requests can read its key. `gitIgnoredAuthors` in
`.github/renovate.json` holds the commit email, so Renovate keeps updating the
branch. On `main`, `dist/` can't go stale: its ruleset requires a pull
request to pass CI on the latest `main` before it merges. `rebaseWhen` in the
Renovate config overrides the shared preset, which would leave Renovate's pull
requests behind `main`.

The README is a short overview; the detail is in `docs/`, one page per topic.
The examples in both pin this repo's latest releases. Renovate updates them
after each release and merges the change itself, so hk's `doc_pins` step
checks that each action, input and task script an example uses exists in the
release it pins. An example of an unreleased input fails it: document the
input in prose, and add it to the example once it's released.

Run `mise run test:affected` for a local PR check against `origin/main`.
The CI environment adds a dependency from shared code to the root so
toolchain changes select the library and both packages. Keep that edge out of
the release environment because a release path of `.` matches the whole
repository.

Each project has a `verify` task, which runs its own `typecheck` (its
`tsconfig.json` extends the root one) and then its tests.
`shared/tsconfig.json` also includes the root vitest and tsdown configs, as
no other job covers them. Tests import only
their own package and `shared/`, never another package. `shared/` tests
`checkMise` directly; each package tests that its actions run it first.
Each package has an entry point test that runs its committed `dist/`
entries the way GitHub does, through `shared/__fixtures__/entry.ts`. Tests drive
each action's `run()`, asserting only on its outputs, job summary, logs, the
files it changed and the fake GitHub repository's state. Tests for
`affected` can run each job in the returned matrix with real mise to check
which gate tasks run and how often.
Fixtures live with the package that uses them. In `shared/__fixtures__/`,
`monorepo.ts` builds a fixture monorepo with real git and mise in a
temporary directory, `core.ts` is a fake `@actions/core`, and `mise.ts`
puts a fake or missing mise on PATH. `release/__fixtures__/github.ts` is a
fake GitHub API, a local HTTP server holding one in-memory repository. Only
`release/release-pull-requests.ts` exposes the GitHub interface to the actions.
Its private modules in `release/github/` handle the shared client and branch
lookup, pull request discovery, release proposal writes, auto-merge, branch
rules, tag and release operations, finding the pull requests a release
includes, and pull request comments. The client belongs to one action invocation.

## Agent skills

### Issue tracker

GitHub Issues on `CallumKerson/mise-monorepo-actions`, via `gh`. See
`docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`,
`ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the root. See
`docs/agents/domain.md`.
