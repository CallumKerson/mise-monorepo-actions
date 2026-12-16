#!/usr/bin/env bash
# Keeps dist/ a fresh build of every action.
#
#   dist.sh fix    rebuilds dist/ and stages the whole of it, deletions included
#   dist.sh check  rebuilds dist/ in place and fails when it differs from the
#                  index, untracked files included
set -euo pipefail

mode=${1:?usage: dist.sh check|fix}

# tsdown empties dist/ first, so a chunk no entry uses any more is deleted
pnpm exec tsdown --logLevel warn

case "$mode" in
fix)
	git add --all -- dist
	;;
check)
	untracked=$(git ls-files --others --exclude-standard -- dist)
	if git diff --quiet -- dist && [ -z "$untracked" ]; then
		exit 0
	fi
	git status --short --untracked-files=all -- dist
	echo "dist/ is not a fresh build of the source. Run mise run build and commit dist/" >&2
	exit 1
	;;
*)
	echo "usage: dist.sh check|fix" >&2
	exit 2
	;;
esac
