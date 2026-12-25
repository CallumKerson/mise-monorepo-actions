# Changelog

## [release-v0.8.0](https://github.com/CallumKerson/mise-monorepo-actions/releases/tag/release-v0.8.0)

### Features

- link releases and pull requests in the default changelog ([#165](https://github.com/CallumKerson/mise-monorepo-actions/pull/165))

## release-v0.7.0

### Features

- name the failing package in errors (#162)

## release-v0.6.0

### Features

- add an auto-merge input to propose (#159)

## release-v0.5.0

### Features

- give each package's folder in plan and reconcile outputs (#150)

### Fixes

- accept any version format and check it before proposing (#146)
- fail reconcile when title and release commit disagree (#148)
- keep release pull requests up to date when a ruleset requires it (#158)

## release-v0.4.0

### Breaking changes

- order release notes and leave out build dependencies (#144)

## release-v0.3.0

### Dependencies

- pin dependencies (#121)
- update dependency typescript to v7.1.2 (#131)
- lock file maintenance (#134)
- update dependency tsdown to v0.23.11 (#122)

### Features

- write the default release tasks in Bash (#141) (breaking)

## release-v0.2.1

### Fixes

- bump the minor version for features on 0.x (#114)

## release-v0.2.0

### Features

- rename release/prepare to release/propose (#105) (breaking)
- rename release/draft to release/reconcile (#106) (breaking)

## release-v0.1.3

### Features

- leave the version heading out of default release notes (#103)

## release-v0.1.2

### Fixes

- hold a package back until its draft is published (#101)

## release-v0.1.1

### Features

- comment on the pull requests a published release includes (#87)

## release-v0.1.0

### Features

- scaffold the repo with a tracer full run (#26)
- choose the base from the event and output changed files (#27)
- check gate task coverage and add extra tasks (#28)
- output languages and disable-tools (#29)
- list packages with something to release (#30)
- open a release pull request with release/prepare (#31)
- update or skip an open release pull request (#33)
- tag merged release pull requests and draft releases (#35)
- publish a draft release (#36)
- check mise is new enough before every action (#37)
- provide default git-cliff release tasks (#73)

### Fixes

- skip release writes when the default branch moves (#59)
- require a clean checkout before preparing release files (#60)
- restrict release pull requests to the default branch (#61)
- reject unsupported release file changes (#72)
- report unexpected release branch reset failures (#69)
- reject overlapping release tag patterns (#63)
- write changelogs that pass Markdown linting (#84)
- keep release pull requests open when updating them (#85)

### Performance

- reuse release history for each action invocation (#76)
