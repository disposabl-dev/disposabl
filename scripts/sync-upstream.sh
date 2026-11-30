#!/usr/bin/env bash
set -euo pipefail

UPSTREAM_URL="https://github.com/disposabl-dev/create-disposabl-app.git"
SYNC_BRANCH="${1:-sync/upstream-main}"

if ! git remote get-url upstream >/dev/null 2>&1; then
  git remote add upstream "$UPSTREAM_URL"
fi

if [[ -n "$(git status --porcelain)" ]]; then
  echo "Working tree has uncommitted changes. Commit or stash them first." >&2
  exit 1
fi

git fetch origin main
git fetch --no-tags upstream main

upstream_sha=$(git rev-parse upstream/main)
short_sha=$(git rev-parse --short upstream/main)

if git merge-base --is-ancestor "$upstream_sha" origin/main; then
  echo "origin/main is already up to date with upstream/main (${short_sha})."
  exit 0
fi

git checkout -B "$SYNC_BRANCH" origin/main

set +e
git merge --no-commit --no-ff "$upstream_sha"
merge_exit=$?
set -e

# Keep starter-only workflows absent from disposabl
for wf in .github/workflows/create-disposabl-app.yml .github/workflows/refresh.yml .github/workflows/cache-platform.yml; do
  if git ls-files --unmerged -- "$wf" | grep -q . || [[ -e "$wf" ]]; then
    git rm -f --ignore-unmatch "$wf"
  fi
done

conflicts=$(git diff --name-only --diff-filter=U)
if [[ -n "$conflicts" ]]; then
  echo ""
  echo "Merge conflicts detected in:"
  printf '  - %s\n' $conflicts
  echo ""
  echo "Resolve the conflicts above, then run:"
  echo "  git add ."
  echo "  git commit -m \"chore: sync upstream create-disposabl-app (${short_sha})\""
  echo "  git push -u origin ${SYNC_BRANCH}"
  echo "  gh pr create --base main --head ${SYNC_BRANCH} --fill"
  exit 1
fi

if [[ $merge_exit -ne 0 ]] || ! git diff --cached --quiet; then
  git commit -m "chore: sync upstream create-disposabl-app (${short_sha})"
fi

git push --force-with-lease -u origin "$SYNC_BRANCH"
if command -v gh >/dev/null 2>&1; then
  existing_pr=$(gh pr list --head "$SYNC_BRANCH" --state open --json url --jq '.[0].url // empty')
  if [[ -n "$existing_pr" ]]; then
    echo "Updated PR: $existing_pr"
  else
    gh pr create --base main --head "$SYNC_BRANCH" \
      --title "chore: sync upstream create-disposabl-app (${short_sha})" \
      --body "Synced upstream commits from \`disposabl-dev/create-disposabl-app\` (\`${short_sha}\`)."
  fi
fi
