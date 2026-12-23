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
  if [[ $1 =~ ^[[:space:]]*\[ ]]; then
    jq -r '.[]' <<<"$1"
  else
    tr -s '[:space:]' '\n' <<<"$1"
  fi
}

# Prints the string $3 in the table $2 of the TOML manifest $1
toml_value() {
  awk -v table="$2" -v key="$3" '
    /^[ \t]*\[/ { inside = ($0 ~ "^[ \t]*\\[" table "\\]") }
    inside && $0 ~ "^[ \t]*" key "[ \t]*=[ \t]*[\"\047]" {
      split($0, parts, /["\047]/)
      print parts[2]
      found = 1
      exit
    }
    END { exit !found }
  ' "$1" || fail "no static $3 in [$2] in $1"
}

# Prints the TOML manifest $1 with the version in the table $2 set to $3
set_manifest_version() {
  awk -v table="$2" -v version="$3" '
    /^[ \t]*\[/ { inside = ($0 ~ "^[ \t]*\\[" table "\\]") }
    inside && !done && /^[ \t]*version[ \t]*=/ {
      sub(/["\047][^"\047]*["\047]/, "\"" version "\"")
      done = 1
    }
    { print }
  ' "$1"
}

# Prints the lockfile $1 with package $2 moved from version $3 to $4. Fails
# unless it's the only package of that name, as the edit would be a guess.
set_lock_version() {
  awk -v name="name = \"$2\"" -v old="version = \"$3\"" -v new="version = \"$4\"" '
    /^\[/ { inside = 0 }
    $0 == name { inside = 1; named++ }
    inside && $0 == old { $0 = new; changed++ }
    { print }
    END { exit !(named == 1 && changed == 1) }
  ' "$1" || fail "expected one package $2, at $3, in $1"
}

# Prints the package's lockfile $1, at the monorepo root or in the package
find_lock() {
  if [ -f "$root/$1" ]; then
    echo "$root/$1"
  elif [ -f "$package/$1" ]; then
    echo "$package/$1"
  fi
}

# Sets the version in the package's manifest and lockfile. Both edits are ready
# before it writes either, so a failure changes nothing.
write_version() {
  local version=$1 manifest table="" lock name old key contents locked=""
  if [ -f pyproject.toml ]; then
    manifest=pyproject.toml table=project lock=$(find_lock uv.lock)
  elif [ -f Cargo.toml ]; then
    manifest=Cargo.toml table=package lock=$(find_lock Cargo.lock)
  elif [ -f package.json ]; then
    manifest=package.json lock=$(find_lock package-lock.json)
  else
    echo "$version" >VERSION
    return
  fi

  if [ -n "$table" ]; then
    name=$(toml_value $manifest $table name)
    old=$(toml_value $manifest $table version)
    contents=$(set_manifest_version $manifest $table "$version")
    if [ $manifest = pyproject.toml ]; then
      # uv.lock has the normalised name
      name=$(tr '[:upper:]' '[:lower:]' <<<"$name" | sed -E 's/[-_.]+/-/g')
    fi
    if [ -n "$lock" ]; then
      locked=$(set_lock_version "$lock" "$name" "$old" "$version")
    fi
  else
    # shellcheck disable=SC2016 # jq's variables
    contents=$(jq --arg version "$version" '.version = $version' $manifest)
    if [ -n "$lock" ]; then
      key=${package#"$(dirname "$lock")"}
      # shellcheck disable=SC2016 # jq's variables
      locked=$(jq --arg version "$version" --arg key "${key#/}" '
        if .packages[$key] then .packages[$key].version = $version
        elif $key == "" and .packages == null then .
        else error("no entry for \($key)") end
        | if $key == "" then .version = $version else . end' "$lock")
    fi
  fi

  printf '%s\n' "$contents" >$manifest
  if [ -n "$lock" ]; then
    printf '%s\n' "$locked" >"$lock"
  fi
}

next_version() {
  local context releasable released tag
  context=$("${cliff[@]}" --context)
  releasable=$(jq 'any(.[]; .commits != [])' <<<"$context")
  released=$(jq 'any(.[]; .previous)' <<<"$context")
  # git-cliff returns the existing tag when no commits are releasable
  if [ "$releasable" = false ]; then
    return
  fi
  if [ "$released" = true ]; then
    tag=$("${cliff[@]}" --bumped-version)
  else
    # git-cliff rejects a first version without the tag prefix, so read it here
    tag=$(sed -nE "s/^[^#]*initial_tag[\"']?[[:space:]]*=[[:space:]]*[\"']([^\"']*)[\"'].*/\1/p" "$config")
    tag=${tag:-0.1.0}
  fi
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
  [[ $RELEASE_VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]+)?$ ]] ||
    fail "invalid version $RELEASE_VERSION"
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

command -v jq >/dev/null || fail "jq is not on PATH"
cliff=(git-cliff --config "$config" --unreleased --tag-pattern "$RELEASE_TAG_PATTERN")
paths=$(list_paths "$RELEASE_PATHS" && list_paths "${RELEASE_EXTRA_PATHS:-}")
[ -n "$paths" ] || fail "RELEASE_PATHS is empty"
# The path `.` is the whole repository, so it needs no filter
if ! grep -qx '\.' <<<"$paths"; then
  while read -r path; do
    [ -n "$path" ] || continue
    case /$path/ in
      //* | */../*) fail "release path $path must be relative to $root" ;;
    esac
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
