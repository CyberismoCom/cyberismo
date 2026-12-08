#!/bin/sh
# SPDX-FileCopyrightText: Cyberismo Ltd and contributors
# SPDX-License-Identifier: AGPL-3.0-only

# Installs the `cyberismo-dev` binary that CI built for a pull request, or
# for main:
#
#   install.sh 1234
#   install.sh          (or: install.sh main)
#
# The binary is an artifact of the "Binary" workflow run for the pull
# request's newest commit, or of its newest finished run on main. Builds are
# kept in ~/.cyberismo-dev/versions, one directory per pull request and one
# for main, and ~/.local/bin/cyberismo-dev links to the active one.
# `cyberismo-dev self install 1234` runs this script, and so does
# `cyberismo-dev self try 1234`, which sets CYBERISMO_DEV_NO_SWITCH=1 to
# download the build without making it active, and CYBERISMO_DEV_BUILD_FILE to
# a file the build's name is written to. CYBERISMO_DEV_YES=1 installs a pull
# request of a bot or of someone without access without asking.

set -eu

REPO="CyberismoCom/cyberismo"
VERSIONS_DIR="${CYBERISMO_DEV_HOME:-$HOME/.cyberismo-dev}/versions"
BIN_DIR="${CYBERISMO_DEV_BIN_DIR:-$HOME/.local/bin}"

die() {
  echo "cyberismo-dev install: $*" >&2
  exit 1
}

target="${1:-main}"
case "$target" in
  main) name="main" what="main" ;;
  *[!0-9]*) die "usage: install.sh [<pull request number> | main]" ;;
  *) name="pr-$target" what="pull request $target" ;;
esac

# 1. Tools. Actions artifacts cannot be downloaded anonymously, so the GitHub
#    CLI provides the login.
for tool in gh curl unzip; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is required"
done
gh auth status >/dev/null 2>&1 || die "log in to GitHub first: gh auth login"

# 2. Platform.
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) artifact="cyberismo-dev-linux-x64" ;;
  Darwin-arm64) artifact="cyberismo-dev-darwin-arm64" ;;
  *) die "no build for $(uname -s) $(uname -m) (only Linux x86_64 and macOS arm64)" ;;
esac

# 3. The commit to install, and whether its build is already here. For a pull
#    request it is the newest commit; for main, the newest one CI has built
#    successfully (a push to main cancels the build of the one before it),
#    together with that build's run. Runs are filtered by status here, not
#    with --status: GitHub's status filter leaves out some finished runs.
run=
if [ "$target" = main ]; then
  newest=$(gh run list -R "$REPO" --workflow binary.yml --branch main --event push \
    --limit 100 --json headSha,databaseId,conclusion \
    -q 'map(select(.conclusion == "success"))[0] // empty | "\(.headSha) \(.databaseId)"')
  [ -n "$newest" ] || die "no build of main yet"
  sha=${newest% *}
  run=${newest#* }
else
  # Only branches of this repository are built; see binary.yml.
  pr=$(gh api "repos/$REPO/pulls/$target" -q '[.head.sha, .head.ref,
    .head.repo.full_name // "", .user.login, .user.type, .author_association] | @tsv') ||
    die "pull request $target not found in $REPO"
  IFS="$(printf '\t')" read -r sha ref head_repo author author_type association <<EOF
$pr
EOF
  [ "$head_repo" = "$REPO" ] ||
    die "pull request $target comes from a fork; only pull requests from branches of $REPO are built"
  echo "Pull request $target by $author, at $(printf '%s' "$sha" | cut -c1-9)"
  # Installing runs the pull request's code. A branch here can also be pushed
  # by a bot, such as Dependabot with a dependency update, or hold commits of
  # someone without access, so ask before running those.
  case "$author_type:$association" in
    User:OWNER | User:MEMBER | User:COLLABORATOR) ;;
    *)
      [ "${CYBERISMO_DEV_YES:-}" = 1 ] || {
        echo "$author is not a member of $REPO$([ "$author_type" = Bot ] && echo ' (a bot)'). Installing runs this pull request's code on this computer."
        answer=
        if (: </dev/tty) 2>/dev/null; then
          printf 'Continue? [y/N] ' >/dev/tty
          read -r answer </dev/tty || answer=
        fi
        case "$answer" in
          y | Y | yes) ;;
          *) die "not installed; pass --yes (or set CYBERISMO_DEV_YES=1) to install anyway" ;;
        esac
      }
      ;;
  esac
fi
short=$(printf '%s' "$sha" | cut -c1-9)
build="$name-$short"
dest="$VERSIONS_DIR/$build"

if [ -x "$dest/cyberismo-dev" ]; then
  echo "$build is already downloaded"
  # `self run` takes the build of a target touched last.
  touch "$dest/cyberismo-dev"
else
  # 4. For a pull request, the newest CI run for that commit on the pull
  #    request's own branch: a fork can open a pull request at the same
  #    commit, and its run must not be taken. Then this platform's binary
  #    from the run: a run can fail on the other platform and still have the
  #    binary for this one.
  if [ -z "$run" ]; then
    latest=$(REPO="$REPO" REF="$ref" gh api \
      "repos/$REPO/actions/workflows/binary.yml/runs?head_sha=$sha&event=pull_request&per_page=20" \
      -q '[.workflow_runs[] | select(.head_repository.full_name == $ENV.REPO and .head_branch == $ENV.REF)][0] // empty | "\(.id) \(.status)"')
    [ -n "$latest" ] ||
      die "no build of $what at $short. One starts within a minute of a push, but only for pull requests into main that have no merge conflicts"
    run=${latest% *}
    [ "${latest#* }" = completed ] ||
      die "the build of $what at $short is still running: gh run watch $run -R $REPO"
  fi
  found=$(gh api "repos/$REPO/actions/runs/$run/artifacts" \
    -q ".artifacts[] | select(.name == \"$artifact\" and (.expired | not)) | \"\\(.id) \\(.size_in_bytes)\"")
  [ -n "$found" ] ||
    die "the build of $what at $short failed or has expired: gh run view $run -R $REPO"
  artifact_id=${found% *}
  size=${found#* }

  # 5. Download it and check that it runs.
  mkdir -p "$VERSIONS_DIR"
  tmp=$(mktemp -d "$VERSIONS_DIR/.tmp.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  echo "Downloading $build ($((size / 1000000)) MB)"
  # The API redirects to blob storage, which serves each connection at about
  # 1 MB/s, so the zip is fetched as byte ranges over parallel connections
  # and joined in order.
  url=$(curl -fsS -o /dev/null -w '%{redirect_url}' \
    -H "Authorization: Bearer $(gh auth token)" \
    "https://api.github.com/repos/$REPO/actions/artifacts/$artifact_id/zip") ||
    die "download failed"
  [ -n "$url" ] || die "download failed: GitHub gave no download address"
  parts=32
  chunk=$(((size + parts - 1) / parts))
  pids=""
  i=0
  while [ "$i" -lt "$parts" ] && [ $((i * chunk)) -lt "$size" ]; do
    from=$((i * chunk))
    to=$((from + chunk - 1))
    [ "$to" -lt "$size" ] || to=$((size - 1))
    curl -fsS --retry 3 -r "$from-$to" -o "$tmp/part.$i" "$url" &
    pids="$pids $!"
    i=$((i + 1))
  done
  failed=""
  for pid in $pids; do
    wait "$pid" || failed=1
  done
  [ -z "$failed" ] || die "download failed"
  j=0
  while [ "$j" -lt "$i" ]; do
    cat "$tmp/part.$j"
    rm "$tmp/part.$j"
    j=$((j + 1))
  done >"$tmp/artifact.zip"
  [ $(($(wc -c <"$tmp/artifact.zip"))) -eq "$size" ] || die "download failed: incomplete"
  unzip -q "$tmp/artifact.zip" -d "$tmp"
  rm "$tmp/artifact.zip"
  chmod +x "$tmp/cyberismo-dev"
  # unzip keeps the time of the build; `self run` orders by download.
  touch "$tmp/cyberismo-dev"
  "$tmp/cyberismo-dev" --version >/dev/null || die "the downloaded binary does not run"
  mv "$tmp" "$dest"
fi

# 6. Make it the active build, unless asked not to, and drop older builds of
#    the same pull request (or of main), except the active one.
active=
if [ "${CYBERISMO_DEV_NO_SWITCH:-}" = 1 ]; then
  if link=$(readlink "$BIN_DIR/cyberismo-dev" 2>/dev/null); then
    active=$(dirname "$link")
  fi
else
  mkdir -p "$BIN_DIR"
  ln -sfn "$dest/cyberismo-dev" "$BIN_DIR/cyberismo-dev"
fi
for old in "$VERSIONS_DIR/$name-"*; do
  [ "$old" = "$dest" ] || [ "$old" -ef "$active" ] || rm -rf "$old"
done
[ -z "${CYBERISMO_DEV_BUILD_FILE:-}" ] || printf '%s\n' "$build" >"$CYBERISMO_DEV_BUILD_FILE"
[ "${CYBERISMO_DEV_NO_SWITCH:-}" = 1 ] && exit 0
echo "cyberismo-dev is now $build"

case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "Note: $BIN_DIR is not on your PATH" ;;
esac
