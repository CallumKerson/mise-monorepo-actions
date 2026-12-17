# Changelog

## release-v0.1.0

### Features

- scaffold the repo with a tracer full run (#26)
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
- write changelogs that pass Markdown linting (#84)
- keep release pull requests open when updating them (#85)
