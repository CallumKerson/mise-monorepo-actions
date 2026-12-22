#!/usr/bin/env bash
# Opens or updates a pull request that commits the dist/ folders built in $BUILT
# to main as the $APP_SLUG GitHub App, and sets it to merge once CI passes. When
# main is already fresh, closes any such pull request instead. $GH_TOKEN is the
# app's.
set -euo pipefail

branch=build/rebuild-dist
# A fix, so that a release tagged while main was stale is followed by another
title="fix(deps): rebuild dist"

dists=(affected/dist release/dist)

for dist in "${dists[@]}"; do
	rm -rf "$dist"
	cp -R "$BUILT/$dist" "$dist"
done
git add --all -- "${dists[@]}"

pr=$(gh pr list --head "$branch" --base main --state open --json number --jq '.[0].number // empty')

if git diff --cached --quiet; then
	echo "Every dist/ is already a fresh build"
	if [ -n "$pr" ]; then
		gh pr close "$pr" --comment "main is a fresh build again." --delete-branch
	fi
	exit 0
fi

# The app's commit email, which Renovate's config holds too
email=$(jq --exit-status --raw-output '.gitIgnoredAuthors[0]' .github/renovate.json)
git config user.name "${APP_SLUG}[bot]"
git config user.email "$email"
gh auth setup-git

git switch --create "$branch"
git commit --message "$title"
# Only this script writes the branch, so replace what an earlier run left there
git push --force origin "$branch"

if [ -z "$pr" ]; then
	gh pr create --base main --head "$branch" --title "$title" --body \
		"\`dist/\` on \`main\` isn't a fresh build of the source, as pull requests that each passed CI merged one after the other. This rebuilds it, and merges itself once CI passes."
fi
gh pr merge "$branch" --auto --squash
