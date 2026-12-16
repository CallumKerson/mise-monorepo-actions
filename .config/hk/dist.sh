#!/usr/bin/env bash
# Keeps each package's dist/ a fresh build of its actions.
#
#   dist.sh fix    rebuilds every dist/ and stages all of it, deletions included
#   dist.sh check  rebuilds every dist/ in place and fails when one differs
#                  from the index, untracked files included
set -euo pipefail

mode=${1:?usage: dist.sh check|fix}

# One per build in tsdown.config.ts
dists=(affected/dist release/dist)

# tsdown empties each dist/ first, so a chunk no entry uses any more is deleted
pnpm exec tsdown --logLevel warn

case "$mode" in
fix)
	git add --all -- "${dists[@]}"
	;;
check)
	untracked=$(git ls-files --others --exclude-standard -- "${dists[@]}")
	if git diff --quiet -- "${dists[@]}" && [ -z "$untracked" ]; then
		exit 0
	fi
	git status --short --untracked-files=all -- "${dists[@]}"
	echo "A dist/ is not a fresh build of the source. Run mise run build and commit it" >&2
	exit 1
	;;
*)
	echo "usage: dist.sh check|fix" >&2
	exit 2
	;;
esac
