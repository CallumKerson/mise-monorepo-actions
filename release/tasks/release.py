#!/usr/bin/env python3
"""Default next-version and prepare-release tasks for mise monorepos."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tomllib


def capture(command, cwd, env=None):
    return subprocess.run(command, cwd=cwd, env=env, check=True, text=True, stdout=subprocess.PIPE).stdout


def release_paths(value):
    if value.lstrip().startswith("["):
        paths = json.loads(value)
        if not isinstance(paths, list) or not all(isinstance(path, str) for path in paths):
            raise ValueError("release paths must be a JSON array of strings")
        return paths
    return value.split()


def cliff_config(package):
    config = os.getenv("RELEASE_CLIFF_CONFIG")
    return package / config if config else Path(__file__).resolve().with_name("cliff.toml")


def cliff_command(root, config):
    command = ["git-cliff", "--config", str(config), "--unreleased",
               "--tag-pattern", os.environ["RELEASE_TAG_PATTERN"]]
    paths = release_paths(os.environ["RELEASE_PATHS"])
    paths += release_paths(os.getenv("RELEASE_EXTRA_PATHS", ""))
    if "." in paths:
        return command
    if not paths:
        raise ValueError("RELEASE_PATHS is empty")
    for name in dict.fromkeys(paths):
        relative = Path(name)
        if relative.is_absolute() or ".." in relative.parts:
            raise ValueError(f"release path {name!r} must be relative to {root}")
        literal = re.sub(r"([*?\[\]{}])", r"[\1]", relative.as_posix())
        command += ["--include-path", literal, "--include-path", f"{literal}/**"]
    return command


def next_version(command, root, config):
    # git-cliff can return the existing tag when no commits are releasable.
    context = json.loads(capture([*command, "--context"], root))
    if not any(release["commits"] for release in context):
        return
    if any(release.get("previous") for release in context):
        tag = capture([*command, "--bumped-version"], root).strip()
    else:
        # The bare initial version need not match a package's tag prefix.
        tag = tomllib.loads(read_text(config)).get("bump", {}).get("initial_tag", "0.1.0")
    prefix = re.match(os.environ["RELEASE_TAG_PATTERN"], tag)
    print(tag[prefix.end() - 1:] if prefix else tag)


def read_text(file):
    return file.read_bytes().decode("utf-8")


def write_version_line(block, version):
    pattern = re.compile(r"""^([ \t]*version[ \t]*=[ \t]*)(["'])([^\r\n]*?)\2(?=[ \t]*(?:#|$|\r))""", re.M)
    new, count = pattern.subn(lambda match: match[1] + match[2] + version + match[2], block)
    if count != 1:
        raise ValueError("expected one static version assignment")
    return new


def toml_manifest(file, section, version):
    text = read_text(file)
    fields = tomllib.loads(text)[section]
    old = fields["version"]
    if not isinstance(old, str):
        raise ValueError(f"{file} requires a static {section}.version")
    pattern = re.compile(r"(^\[" + section + r"\][^\r\n]*\r?\n)([\s\S]*?)(?=^\s*\[|\Z)", re.M)
    result, count = pattern.subn(lambda match: match[1] + write_version_line(match[2], version), text)
    if count != 1:
        raise ValueError(f"cannot locate [{section}] in {file}")
    fields["version"] = version
    if tomllib.loads(result)[section] != fields:
        raise ValueError(f"could not set {section}.version in {file}")
    return result, fields["name"], old


def local_package(entry, lock, package, name, old):
    canonical = lambda value: re.sub(r"[-_.]+", "-", value).lower()
    if entry.get("version") != old:
        return False
    source = entry.get("source")
    if lock.name == "Cargo.lock":
        return source is None and entry.get("name") == name
    if canonical(entry.get("name", "")) != canonical(name) or not isinstance(source, dict):
        return False
    return any(
        (lock.parent / source[key]).resolve() == package
        for key in ("editable", "virtual", "directory") if key in source
    )


def toml_lock(lock, package, name, old, version):
    text = read_text(lock)
    blocks = re.split(r"(?=^\[\[package\]\])", text, flags=re.M)
    matches = []
    for index, block in enumerate(blocks[1:], start=1):
        entry, = tomllib.loads(block)["package"]
        if local_package(entry, lock, package, name, old):
            matches.append(index)
    if len(matches) != 1:
        raise ValueError(f"expected one local {name} {old} entry in {lock}")
    index = matches[0]
    # Only replace the package's own version, before its nested tables.
    # The first table header starts at offset zero; skip it before splitting.
    header, newline, body = blocks[index].partition("\n")
    entry, *rest = re.split(r"(?=^\[)", body, maxsplit=1, flags=re.M)
    blocks[index] = header + newline + write_version_line(entry, version) + "".join(rest)
    updated = "".join(blocks)
    # Other packages can refer to this entry by name and version when multiple
    # versions are locked. Keep those local-package references in sync.
    if lock.name == "Cargo.lock":
        updated = updated.replace(json.dumps(f"{name} {old}"), json.dumps(f"{name} {version}"))
    else:
        reference = re.compile(
            r"(\{[^{}\n]*\bname\s*=\s*" + re.escape(json.dumps(name))
            + r"[^{}\n]*\bversion\s*=\s*)" + re.escape(json.dumps(old))
            + r"(?=[^{}\n]*\bsource\s*=\s*\{\s*(?:editable|virtual|directory)\s*=)"
        )
        updated = reference.sub(lambda match: match[1] + json.dumps(version), updated)
    tomllib.loads(updated)
    return updated


def json_text(value, original):
    indent_match = re.search(r"\n([ \t]+)\S", original)
    indent = indent_match[1] if indent_match else None
    newline = "\r\n" if "\r\n" in original else "\n"
    separators = None if indent else (",", ":")
    text = json.dumps(value, indent=indent, ensure_ascii=False, separators=separators)
    return text.replace("\n", newline) + (newline if original.endswith("\n") else "")


def npm_versions(manifest, lock, package, version):
    text = read_text(manifest)
    data = json.loads(text)
    data["version"] = version
    edits = {manifest: json_text(data, text)}
    if lock is None:
        return edits
    text = read_text(lock)
    data = json.loads(text)
    relative = package.relative_to(lock.parent).as_posix()
    key = "" if relative == "." else relative
    packages = data.get("packages", {})
    if key in packages:
        packages[key]["version"] = version
    elif key or packages:
        raise ValueError(f"no workspace entry for {package} in {lock}")
    if not key:
        data["version"] = version
    # npm v2 also carries the v1 compatibility dependency tree. Workspace
    # links have a file: value and require no change.
    edits[lock] = json_text(data, text)
    return edits


def existing_lock(root, package, name):
    return next((path for path in (root / name, package / name) if path.is_file()), None)


def version_edits(root, package, version):
    for manifest_name, section, lock_name in (
        ("pyproject.toml", "project", "uv.lock"),
        ("Cargo.toml", "package", "Cargo.lock"),
        ("package.json", None, "package-lock.json"),
    ):
        manifest = package / manifest_name
        if not manifest.is_file():
            continue
        lock = existing_lock(root, package, lock_name)
        if section is None:
            return npm_versions(manifest, lock, package, version)
        contents, name, old = toml_manifest(manifest, section, version)
        edits = {manifest: contents}
        if lock is not None:
            edits[lock] = toml_lock(lock, package, name, old, version)
        return edits
    return {package / "VERSION": version + "\n"}


def prepare_release(command, root, package):
    version = os.environ["RELEASE_VERSION"]
    if not re.fullmatch(r"\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?", version):
        raise ValueError(f"invalid version for the default release task: {version!r}")
    tag = os.environ["RELEASE_TAG"]
    entry, notes = (render(command, root, tag, output) for output in ("changelog", "notes"))
    edits = version_edits(root, package, version)
    changelog = package / "CHANGELOG.md"
    current = read_text(changelog) if changelog.is_file() else "# Changelog\n"
    heading, separator, previous = current.partition("\n")
    if not heading.startswith("# "):
        heading, previous = "# Changelog", current
    newline = "\r\n" if separator and heading.endswith("\r") else "\n"
    edits[changelog] = heading.rstrip("\r") + newline * 2 + entry.replace("\n", newline) + newline
    if previous.strip():
        edits[changelog] += newline + previous.lstrip("\r\n")
    for file, contents in edits.items():
        file.write_bytes(contents.encode("utf-8"))
    print(notes)


def render(command, root, tag, output):
    """Renders the release for `output`, `changelog` or `notes`, which templates read as RELEASE_OUTPUT."""
    env = {**os.environ, "RELEASE_OUTPUT": output}
    text = capture([*command, "--tag", tag, "--strip", "all"], root, env).strip()
    if not text:
        raise ValueError(f"git-cliff produced no release {output} for {tag}")
    return text


def main():
    package = Path.cwd()
    root = Path(capture(["git", "rev-parse", "--show-toplevel"], package).strip())
    mode = os.environ["RELEASE_TASK"]
    config = cliff_config(package)
    command = cliff_command(root, config)
    if mode == "next-version":
        next_version(command, root, config)
    elif mode == "prepare-release":
        prepare_release(command, root, package)
    else:
        raise ValueError(f"unknown RELEASE_TASK {mode!r}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.CalledProcessError, KeyError, ValueError) as error:
        sys.exit(f"release task: {error}")
