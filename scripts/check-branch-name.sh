#!/bin/bash
set -e

branch="${1:-$(git rev-parse --abbrev-ref HEAD 2>/dev/null)}"

if [ -z "$branch" ] || [ "$branch" = "HEAD" ]; then
  echo "[check-branch] no branch detected (detached HEAD?) — skipping"
  exit 0
fi

here="$(cd "$(dirname "$0")" && pwd)"
base=$(node --input-type=module -e \
  "import { mergeTarget } from '$here/lib/base-branch.mjs';
   const t = mergeTarget(process.cwd());
   if (t.branch) console.log(t.branch);" 2>/dev/null || true)

case "$branch" in
  main|master|HEAD)
    exit 0
    ;;
esac

if [ -n "$base" ] && [ "$branch" = "$base" ]; then
  exit 0
fi

length=${#branch}
if [ "$length" -gt 60 ]; then
  echo "[check-branch] FAIL: branch '$branch' is ${length} chars (max 60)"
  exit 1
fi

if echo "$branch" | grep -qE '[[:space:]]'; then
  echo "[check-branch] FAIL: branch '$branch' contains whitespace"
  exit 1
fi
if echo "$branch" | grep -qE '_'; then
  echo "[check-branch] FAIL: branch '$branch' contains underscore — use hyphens"
  exit 1
fi
if echo "$branch" | grep -qE '/{2,}'; then
  echo "[check-branch] FAIL: branch '$branch' has consecutive slashes"
  exit 1
fi

# Before the pattern, which would take `ISS-261-262-rc6` (slug `262-rc6`) as one issue.
if echo "$branch" | grep -qE '^ISS-[0-9]+-[0-9]+'; then
  echo "[check-branch] FAIL: '$branch' looks like a multi-issue branch (ISS-A-B-…)."
  echo "[check-branch]       Split into one branch per issue. See ADR 0014."
  exit 1
fi
if echo "$branch" | grep -qE '^ISS-[a-z]'; then
  echo "[check-branch] FAIL: '$branch' has no issue sequence number."
  echo "[check-branch]       Use ISS-<seq>-<slug>, e.g. ISS-279-job-handler."
  exit 1
fi
if echo "$branch" | grep -qE '[A-Z]'; then
  if ! echo "$branch" | grep -qE '^ISS-'; then
    echo "[check-branch] FAIL: branch '$branch' has uppercase — kebab-case lowercase only."
    exit 1
  fi
  if echo "$branch" | grep -qE '^ISS-[0-9]+(-chunk-[a-z])?-.*[A-Z]'; then
    echo "[check-branch] FAIL: branch '$branch' has uppercase in the slug — kebab-case lowercase only."
    exit 1
  fi
fi

SLUG='[a-z0-9]+(-[a-z0-9]+)*'

ISS_RX="^ISS-[0-9]+(-chunk-[a-z])?-${SLUG}$"

TYPE_RX="^(feat|fix|docs|chore|refactor|test|perf)/(gh-[0-9]+-)?${SLUG}$"

if echo "$branch" | grep -qE "$ISS_RX"; then
  exit 0
fi

if echo "$branch" | grep -qE "$TYPE_RX"; then
  exit 0
fi

cat <<EOF >&2
[check-branch] FAIL: branch '$branch' does not match any accepted pattern.

Accepted forms:
  ISS-<seq>-<slug>                    (maintainer / Forge pipeline)
  ISS-<seq>-chunk-<a-z>-<slug>        (epic split)
  feat/<slug>                         (external contributor)
  fix/<slug>
  fix/gh-<num>-<slug>                 (link a GitHub issue)
  docs/<slug>  chore/<slug>  refactor/<slug>  test/<slug>  perf/<slug>

Rules:
  - <slug> is kebab-case lowercase (a-z, 0-9, hyphen), 2-50 chars
  - Total branch name ≤ 60 chars
  - One issue per branch (no ISS-A-B-…)

Also exempt: the branch this checkout's work lands on, read from the remote's
recorded default. This checkout reads that as '${base:-none}'. If the remote has
moved its default, refresh it: git remote set-head origin -a

Override: SKIP_PREPUSH=1 git push  (use sparingly — emergency only).

EOF
exit 1
