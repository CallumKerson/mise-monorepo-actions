#!/usr/bin/env bash
# Default next-version and prepare-release tasks for mise monorepos.
# Works with the bash 3.2 and awk that macOS ships.
set -euo pipefail

fail() {
  echo "release task: $1" >&2
  exit 1
}

# Prints a list of paths, a JSON array or separated by spaces, one per line
list_paths() {
  case $1 in
    "["*) jq -r '.[]' <<<"$1" ;;
    *) tr -s '[:space:]' '\n' <<<"$1" ;;
  esac
}

# Prints file $1 with the version set to $2 in the first `version = "..."` line
# after the line $3, before the next table. Fails when there isn't one.
set_toml_version() {
  awk -v version="$2" -v start="$3" '
    /^\[/ { inside = 0 }
    $0 == start { inside = 1 }
    inside && !done && /^version *= *"/ {
      sub(/"[^"]*"/, "\"" version "\"")
      done = 1
    }
    { print }
    END { exit !done }
  ' "$1" || fail "no static version after '$3' in $1"
}

# Runs a command and replaces file $1 with its output
rewrite() {
  local file=$1 contents
  shift
  contents=$("$@") || exit 1
  printf '%s\n' "$contents" >"$file"
}

# Prints the package's lockfile $1, at the monorepo root or in the package
find_lock() {
  if [ -f "$root/$1" ]; then
    echo "$root/$1"
  elif [ -f "$package/$1" ]; then
    echo "$package/$1"
  fi
}

# Prints the name in the TOML manifest $1's table $2
toml_name() {
  awk -v table="[$2]" '
    /^\[/ { inside = ($0 == table) }
    inside && /^name *= *"/ { split($0, parts, "\""); print parts[2]; exit }
  ' "$1"
}

write_version() {
  local version=$1 lock name key
  if [ -f pyproject.toml ]; then
    # uv.lock has the normalised name
    name=$(toml_name pyproject.toml project | tr '[:upper:]' '[:lower:]' | sed -E 's/[-_.]+/-/g')
    rewrite pyproject.toml set_toml_version pyproject.toml "$version" "[project]"
    lock=$(find_lock uv.lock)
  elif [ -f Cargo.toml ]; then
    name=$(toml_name Cargo.toml package)
    rewrite Cargo.toml set_toml_version Cargo.toml "$version" "[package]"
    lock=$(find_lock Cargo.lock)
  elif [ -f package.json ]; then
    # shellcheck disable=SC2016 # jq's variables
    rewrite package.json jq --arg version "$version" '.version = $version' package.json
    lock=$(find_lock package-lock.json)
    if [ -n "$lock" ]; then
      key=${package#"$(dirname "$lock")"}
      # shellcheck disable=SC2016 # jq's variables
      rewrite "$lock" jq --arg version "$version" --arg key "${key#/}" '
        if .packages[$key] then .packages[$key].version = $version
        else error("no entry for \($key)") end
        | if $key == "" then .version = $version else . end' "$lock"
    fi
    return
  else
    echo "$version" >VERSION
    return
  fi
  if [ -n "$lock" ]; then
    # Another package with the same name would make the edit a guess
    [ "$(grep -cxF "name = \"$name\"" "$lock")" = 1 ] || fail "expected one $name entry in $lock"
    rewrite "$lock" set_toml_version "$lock" "$version" "name = \"$name\""
  fi
}

next_version() {
  local context tag
  context=$("${cliff[@]}" --context)
  # git-cliff returns the existing tag when no commits are releasable
  jq -e 'any(.[]; .commits != [])' <<<"$context" >/dev/null || return 0
  if ! jq -e 'any(.[]; .previous)' <<<"$context" >/dev/null; then
    # git-cliff rejects a first version without the tag prefix, so read it here
    tag=$(sed -nE 's/^initial_tag *= *"([^"]*)".*/\1/p' "$config")
    echo "${tag:-0.1.0}"
    return
  fi
  tag=$("${cliff[@]}" --bumped-version)
  # The pattern ends with the version's first digit
  if [[ $tag =~ $RELEASE_TAG_PATTERN ]]; then
    tag=${tag:$((${#BASH_REMATCH[0]} - 1))}
  fi
  echo "$tag"
}

# Renders the release for $1, `changelog` or `notes`, which templates read as
# RELEASE_OUTPUT
render() {
  local text
  text=$(RELEASE_OUTPUT=$1 "${cliff[@]}" --tag "$RELEASE_TAG" --strip all | sed '/./,$!d')
  [ -n "$text" ] || fail "git-cliff produced no release $1 for $RELEASE_TAG"
  echo "$text"
}

prepare_release() {
  local entry notes heading="# Changelog" previous=""
  entry=$(render changelog)
  notes=$(render notes)
  cd "$package"
  write_version "$RELEASE_VERSION"
  if [ -f CHANGELOG.md ]; then
    previous=$(sed '/./,$!d' CHANGELOG.md)
    if [[ $previous == "# "* ]]; then
      heading=${previous%%$'\n'*}
      previous=$(sed 1d <<<"$previous" | sed '/./,$!d')
    fi
  fi
  printf '%s\n\n%s\n' "$heading" "$entry${previous:+$'\n\n'$previous}" >CHANGELOG.md
  echo "$notes"
}

package=$(pwd -P)
root=$(git rev-parse --show-toplevel)
case ${RELEASE_CLIFF_CONFIG:-} in
  "") config="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/cliff.toml" ;;
  /*) config=$RELEASE_CLIFF_CONFIG ;;
  *) config=$package/$RELEASE_CLIFF_CONFIG ;;
esac

cliff=(git-cliff --config "$config" --unreleased --tag-pattern "$RELEASE_TAG_PATTERN")
paths=$(list_paths "$RELEASE_PATHS" && list_paths "${RELEASE_EXTRA_PATHS:-}")
[ -n "$paths" ] || fail "RELEASE_PATHS is empty"
# The path `.` is the whole repository, so it needs no filter
if ! grep -qx '\.' <<<"$paths"; then
  while read -r path; do
    [ -n "$path" ] || continue
    # git-cliff reads paths as globs
    # shellcheck disable=SC2001 # too complex for a parameter expansion
    path=$(sed 's/[][*?{}]/[&]/g' <<<"$path")
    cliff+=(--include-path "$path" --include-path "$path/**")
  done <<<"$paths"
fi
cd "$root"

case $RELEASE_TASK in
  next-version) next_version ;;
  prepare-release) prepare_release ;;
  *) fail "unknown RELEASE_TASK $RELEASE_TASK" ;;
esac
