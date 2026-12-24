# Changelog

## affected-v0.3.0

### Features

- make the job summary easier to read (#119)

### Fixes

- show every reason mise gives in the job summary (#142)

## affected-v0.2.0

### Features

- require gates on project dependencies (#97) (breaking)

## affected-v0.1.0

### Features

- scaffold the repo with a tracer full run (#26)
- choose the base from the event and output changed files (#27)
- check gate task coverage and add extra tasks (#28)
- output languages and disable-tools (#29)
- list packages with something to release (#30)
- check mise is new enough before every action (#37)

### Fixes

- keep affected gates when extra tasks depend on them (#58)
- include both rename paths in affected event outputs (#68)
