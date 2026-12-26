#!/usr/bin/env bash
# Data lives on branches of this repository. Usage, from inside a checkout:
#   branch.sh read BRANCH FOLDER            put the branch's files in FOLDER (left empty if there is no such branch)
#   branch.sh publish BRANCH FOLDER MESSAGE replace the branch with one commit holding FOLDER's files
# Connections to GitHub sometimes drop, so each network step gets three tries. A branch that
# exists but can't be read is an error: carrying on would lose what it remembers.
set -euo pipefail
WAIT=${BRANCH_RETRY_SECONDS:-5}
retry() {
  for attempt in 1 2 3; do
    timeout 90 "$@" && return 0
    echo "Attempt $attempt failed: ${*:1:3}" >&2
    sleep "$WAIT"
  done
  return 1
}
action=$1 branch=$2 folder=$3
mkdir -p "$folder"
case "$action" in
  read)
    if ! retry git fetch --quiet --depth 1 origin "$branch"; then
      found=0
      timeout 45 git ls-remote --exit-code --heads origin "$branch" > /dev/null || found=$?
      if [ "$found" -eq 2 ]; then echo "No $branch branch yet"; exit 0; fi
      echo "::error::Could not read the $branch branch"; exit 1
    fi
    git archive FETCH_HEAD | tar -x -C "$folder"
    ;;
  publish)
    origin=$(git remote get-url origin)
    auth=$(git config --get http.https://github.com/.extraheader || true)
    # A throwaway git folder outside the data, so nothing in either place is ever deleted.
    export GIT_DIR GIT_WORK_TREE
    GIT_DIR=$(mktemp -d) GIT_WORK_TREE=$(cd "${folder:?}" && pwd)
    git init -q -b "$branch"
    if [ -n "$auth" ]; then git config http.https://github.com/.extraheader "$auth"; fi
    git config user.name "github-actions[bot]"
    git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
    git add -A
    git commit -q -m "$4"
    # One commit, replaced each time, so the branch never grows.
    retry git push -q --force "$origin" "HEAD:refs/heads/$branch"
    ;;
  *) echo "Unknown action $action" >&2; exit 2 ;;
esac
