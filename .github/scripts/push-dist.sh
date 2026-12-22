#!/usr/bin/env bash
# Commits the dist/ folders built in $BUILT to $BRANCH as the $APP_SLUG GitHub
# App, or does nothing when they match the checkout. $GH_TOKEN is the app's.
set -euo pipefail

dists=(affected/dist release/dist)

for dist in "${dists[@]}"; do
	rm -rf "$dist"
	cp -R "$BUILT/$dist" "$dist"
done
git add --all -- "${dists[@]}"

if git diff --cached --quiet; then
	echo "Every dist/ is already a fresh build"
	exit 0
fi

# Renovate stops updating a branch that has a commit whose author or committer
# it doesn't ignore, so commit with the very email its config ignores
email=$(jq --exit-status --raw-output '.gitIgnoredAuthors[0]' .github/renovate.json)
git config user.name "${APP_SLUG}[bot]"
git config user.email "$email"
gh auth setup-git

git commit --message "build: rebuild dist"
# Rejected if Renovate has moved the branch since, which starts a new run
git push origin "HEAD:refs/heads/$BRANCH"
