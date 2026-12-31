#!/usr/bin/env bash
# Cuts the CLOUD release: bumps the version files in lockstep, folds the changelog.d/ fragments into
# a new CHANGELOG.md section and deletes them, commits, tags and pushes. X.Y.Z and X.Y.Z-rc.N are cut
# on main, tagged vX.Y.Z, and refused RELEASE_SUITE_NOT_GREEN unless the commit's whole suite is green
# (with none it starts one and waits CUT_SUITE_WAIT_MINUTES, 40). X.Y.Z-dev.N is a dev snapshot: it
# reads no suite and is tagged dev-vX.Y.Z-dev.N only once forge-dev serves it (docs/adr/0002).
# --range-run/--project-id report the commit to its release run before the push (ISS-1649), required
# on a dev cut that pushes; --at cuts an earlier commit of the branch; --no-push is a rehearsal.
# Usage: scripts/cut-release.sh X.Y.Z[-rc.N|-dev.N] --headline "plain-language summary" [--at <sha>]
#        [--range-run <runId> --project-id <id>] [--no-push]
set -euo pipefail

VERSION_JSON_FILES=(
  package.json
  packages/core/package.json
  packages/contracts/package.json
  packages/argument-tree/package.json
  packages/observability/package.json
  packages/web-v2/package.json
)

RECORD=CHANGELOG.md
FRAGMENTS=changelog.d

die() { printf '\ncut-release: %s\n' "$*" >&2; exit 1; }

NEW=''; HEADLINE=''; PUSH=1; AT=''; RANGE_RUN=''; PROJECT_ID=''
while [ $# -gt 0 ]; do
  case "$1" in
    --headline) [ $# -ge 2 ] || die "--headline needs a value"; HEADLINE="$2"; shift 2;;
    --at)       [ $# -ge 2 ] || die "--at needs a commit"; AT="$2"; shift 2;;
    --range-run)  [ $# -ge 2 ] || die "--range-run needs the release run's id"; RANGE_RUN="$2"; shift 2;;
    --project-id) [ $# -ge 2 ] || die "--project-id needs the project's id"; PROJECT_ID="$2"; shift 2;;
    --no-push)  PUSH=0; shift;;
    -h|--help)  sed -n '1,11p' "$0"; exit 0;;
    -*)         die "unknown flag $1";;
    *)          [ -z "$NEW" ] || die "version given twice ($NEW, then $1)"; NEW="$1"; shift;;
  esac
done

[ -n "$NEW" ] || die "no version. Usage: scripts/cut-release.sh X.Y.Z --headline \"...\" [--no-push]"
[ -n "$HEADLINE" ] || die "--headline is mandatory: it opens the version section and the in-app What's New feed renders it for every signed-in user"
[[ "$NEW" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+|-dev\.[0-9]+)?$ ]] || die "version '$NEW' is not X.Y.Z, X.Y.Z-rc.N or X.Y.Z-dev.N"
if [[ "$NEW" == *-dev.* ]]; then RELEASE_BRANCH=dev; TAG="dev-v$NEW"; else RELEASE_BRANCH=main; TAG="v$NEW"; fi
RUNNER_BIN=${FORGE_RUNNER_BIN:-forge-runner}
if [ -n "$RANGE_RUN" ] || [ -n "$PROJECT_ID" ]; then
  [ -n "$RANGE_RUN" ] && [ -n "$PROJECT_ID" ] || die "--range-run and --project-id go together: the release run, and the project it is on"
  command -v "$RUNNER_BIN" >/dev/null || die "$RUNNER_BIN is not on PATH: set FORGE_RUNNER_BIN to the forge-runner binary that reports the range"
elif [ "$RELEASE_BRANCH" = dev ] && [ "$PUSH" -eq 1 ]; then
  die "RELEASE_RANGE_UNCHECKED: $NEW would be pushed to dev with no range report before it. Pass --range-run <runId> --project-id <projectId> of the release run, so Forge weighs the commit before it ships; nothing was changed."
fi

HEADLINE_BUDGET=15
HEADLINE_WORDS=$(wc -w <<<"$HEADLINE")
[ "$HEADLINE_WORDS" -le "$HEADLINE_BUDGET" ] || die "--headline is $HEADLINE_WORDS words, budget is $HEADLINE_BUDGET.
It is the line the What's New feed shows above everything else in the release; say what this
release is for, not what is in it \u2014 the bullets carry that."


cd "$(git rev-parse --show-toplevel)"
BRANCH=$(git rev-parse --abbrev-ref HEAD)
[ "$BRANCH" = "$RELEASE_BRANCH" ] || die "on branch '$BRANCH', and $NEW is cut on $RELEASE_BRANCH"
[ -z "$(git status --porcelain)" ] || die "working tree is not clean — commit or stash first:
$(git status --short | head -10)"
git fetch -q origin "$RELEASE_BRANCH"
LOCAL=$(git rev-parse "$RELEASE_BRANCH"); REMOTE=$(git rev-parse "origin/$RELEASE_BRANCH")
CUT="$REMOTE"
if [ -n "$AT" ]; then
  CUT=$(git rev-parse -q --verify "$AT^{commit}") || die "--at $AT names no commit"
  git merge-base --is-ancestor "$CUT" "$REMOTE" || die "--at $AT is not on origin/$RELEASE_BRANCH"
fi
[ "$LOCAL" = "$REMOTE" ] || [ "$LOCAL" = "$CUT" ] || die "$RELEASE_BRANCH ($(git rev-parse --short "$RELEASE_BRANCH")) is not in sync with origin/$RELEASE_BRANCH ($(git rev-parse --short "origin/$RELEASE_BRANCH"))"
[ "$LOCAL" = "$CUT" ] || git checkout -q -B "$RELEASE_BRANCH" "$CUT"
git rev-parse -q --verify "refs/tags/$TAG" >/dev/null && die "tag $TAG already exists locally"
[ -z "$(git ls-remote --tags origin "refs/tags/$TAG")" ] || die "tag $TAG already exists on origin"
for f in "${VERSION_JSON_FILES[@]}"; do [ -f "$f" ] || die "version file missing: $f"; done
[ -f "$RECORD" ] || die "$RECORD is missing"

FRAGMENT_FILES=()
for f in "$FRAGMENTS"/*; do
  if [ -f "$f" ] && [ "$f" != "$FRAGMENTS/README.md" ]; then FRAGMENT_FILES+=("$f"); fi
done
BULLETS=${#FRAGMENT_FILES[@]}
[ "$BULLETS" -gt 0 ] || die "no fragments under $FRAGMENTS/ — nothing to release"
grep -q '^## \[Unreleased\]' "$RECORD" && die "$RECORD still carries \`## [Unreleased]\`; move its entries to $FRAGMENTS/<name>.<section>.md and delete the heading"

# The newest dev section with no tag on origin is one a refused cut left nobody released (ISS-1649):
# this cut folds its entries into [$NEW] and removes its section.
UNTAGGED=''
if [ "$RELEASE_BRANCH" = dev ]; then
  # one process, no pipe: `sed | head -n 1` under pipefail exits 141 once the headings pass a pipe block (ISS-1654)
  PREV=$(sed -n '/^## \[/{s/^## \[\([^]]*\)\].*/\1/p;q;}' "$RECORD")
  if [[ "$PREV" == *-dev.* ]] && [ -z "$(git ls-remote --tags origin "refs/tags/dev-v$PREV")" ]; then
    UNTAGGED=$PREV
  fi
fi

# After every other refusal, so a cut refused for something else starts no suite (REQ-36 BC-10).
if [ "$RELEASE_BRANCH" = main ]; then
  if [ "$PUSH" -eq 1 ]; then
    ACT=(--dispatch --wait "${CUT_SUITE_WAIT_MINUTES:-40}" --poll "${CUT_SUITE_POLL_SECONDS:-30}")
  else
    ACT=()
  fi
  SUITE=$(node scripts/whole-suite.mjs gate --commit "$CUT" --branch "$RELEASE_BRANCH" ${ACT[@]+"${ACT[@]}"} 2>&1) || die "$SUITE"
  printf '%s\n' "$SUITE"
  DURING='while its whole suite ran'
  CUT_IS="the commit this cut was taken on, whose whole suite is green"
else
  printf 'dev snapshot: no whole-suite run is read or started; the nightly suite runs on dev.\n'
  DURING='while the cut ran'
  CUT_IS="the commit this cut was taken on"
fi

# Staged and checked to agree before any moves: a failure half-way leaves every version file at the
# old version, never a split the next reader cannot tell from a deliberate state.
STAGE=$(mktemp -d); trap 'rm -rf "$STAGE"' EXIT
DATE=$(date -u +%F)
FOLDED=0; FOLD_ERROR=''
fold() {
  local f seen out
  for f in "${VERSION_JSON_FILES[@]}"; do
    mkdir -p "$STAGE/$(dirname "$f")"
    jq --arg v "$NEW" '.version = $v' "$f" > "$STAGE/$f" || { FOLD_ERROR="jq failed rewriting $f"; return 1; }
    [ -s "$STAGE/$f" ] || { FOLD_ERROR="staged $f came out empty"; return 1; }
  done
  seen=$(for f in "${VERSION_JSON_FILES[@]}"; do jq -r .version "$STAGE/$f"; done | sort -u)
  { [ "$(wc -l <<<"$seen")" -eq 1 ] && [ "$seen" = "$NEW" ]; } || { FOLD_ERROR="staged files disagree about the version: $(tr '\n' ' ' <<<"$seen")"; return 1; }
  out=$(node scripts/lib/assemble-release.mjs "$RECORD" "$FRAGMENTS" "$NEW" "$DATE" "$HEADLINE" "$UNTAGGED" 2>&1) || { FOLD_ERROR=${out//assemble-release: /}; return 1; }
  FOLDED=$out
  for f in "${VERSION_JSON_FILES[@]}"; do mv "$STAGE/$f" "$f"; done
}
fold || die "could not write [$NEW] into $RECORD from $FRAGMENTS/:
$FOLD_ERROR"

git add -A -- "${VERSION_JSON_FILES[@]}" "$RECORD" "$FRAGMENTS"
git commit -q -m "Release $TAG" -m "$HEADLINE"
RELEASE=$(git rev-parse HEAD)

# The release is merged onto the moved head, head first, so first-parent history stays the landings
# the bisect walks; that merge ships, so it folds every fragment the head carries itself.
RODE=0; ATTEMPT=0; ATTEMPTS=${CUT_PUSH_ATTEMPTS:-3}
while :; do
  ATTEMPT=$((ATTEMPT + 1))
  git fetch -q origin "$RELEASE_BRANCH"
  TIP=$(git rev-parse "origin/$RELEASE_BRANCH")
  if [ "$TIP" != "$CUT" ]; then
    git merge-base --is-ancestor "$CUT" "$TIP" || die "origin/$RELEASE_BRANCH no longer holds $(git rev-parse --short "$CUT"), the commit this cut was taken on. The release commit $(git rev-parse --short "$RELEASE") is local only; nothing was pushed."
    RODE=$(git rev-list --first-parent --count "$CUT..$TIP")
    git checkout -q -B "$RELEASE_BRANCH" "$TIP"
    git merge -q --no-ff --no-commit -s ours "$RELEASE" >/dev/null 2>&1 || die "release commit $(git rev-parse --short "$RELEASE") does not merge onto origin/$RELEASE_BRANCH ($(git rev-parse --short "$TIP")). Nothing was pushed; the release commit is $RELEASE."
    if ! fold; then
      git merge --abort
      die "RELEASE_FRAGMENT_UNFOLDED: $RELEASE_BRANCH landed $RODE commit(s) past $(git rev-parse --short "$CUT") $DURING, and the merge that would ship them cannot fold what they carry into [$NEW]:
$FOLD_ERROR
Nothing was pushed. $RELEASE_BRANCH is at origin/$RELEASE_BRANCH; the release commit is $RELEASE. Land the fix to each fragment, then cut again with --at $CUT."
    fi
    git add -A -- "${VERSION_JSON_FILES[@]}" "$RECORD" "$FRAGMENTS"
    git commit -q -m "Merge release $TAG into $RELEASE_BRANCH" -m "Folds into [$NEW] the $FOLDED fragment(s) this merge ships, $RODE landing(s) past $(git rev-parse --short "$CUT") included."
  else
    git checkout -q -B "$RELEASE_BRANCH" "$RELEASE"
  fi
  LANDED=$(git rev-parse HEAD)

  UNFOLDED=$(git ls-tree -r --name-only "$LANDED" -- "$FRAGMENTS/" | grep -vxF "$FRAGMENTS/README.md" || true)
  if [ -n "$UNFOLDED" ]; then
    git checkout -q -B "$RELEASE_BRANCH" "$TIP"
    die "RELEASE_FRAGMENT_UNFOLDED: $(git rev-parse --short "$LANDED"), the commit this cut would ship, still carries what [$NEW] does not list:
$(sed 's/^/  /' <<<"$UNFOLDED")
A fragment is a file $FRAGMENTS/<name>.<section>.md, no folder. Nothing was pushed. $RELEASE_BRANCH is at origin/$RELEASE_BRANCH; the release commit is $RELEASE."
  fi

  if [ -n "$RANGE_RUN" ] && [ "$PUSH" -eq 1 ]; then
    if ! RANGE_SAID=$("$RUNNER_BIN" release range --project-id "$PROJECT_ID" --run "$RANGE_RUN" --head "$LANDED" 2>&1); then
      git checkout -q -B "$RELEASE_BRANCH" "$TIP"
      die "release run $RANGE_RUN did not take the range of $(git rev-parse --short "$LANDED"), the commit this cut would ship:
$RANGE_SAID
Nothing was pushed: $RELEASE_BRANCH and its version files on origin are as they were, and $NEW is on no branch. $RELEASE_BRANCH is at origin/$RELEASE_BRANCH; the release commit is $RELEASE, local only."
    fi
    printf 'range of %s reported to release run %s:\n%s\n' "$(git rev-parse --short "$LANDED")" "$RANGE_RUN" "$RANGE_SAID"
  fi

  [ "$PUSH" -eq 1 ] || break
  PUSH_SAID=$(git push -q origin "$RELEASE_BRANCH" 2>&1) && break
  if [ "$ATTEMPT" -ge "$ATTEMPTS" ]; then
    git checkout -q -B "$RELEASE_BRANCH" "$CUT"
    die "origin/$RELEASE_BRANCH did not take the release: it moved past $(git rev-parse --short "$TIP") after this cut last read it, $ATTEMPT time(s), or refused the push:
$PUSH_SAID
Nothing was pushed, and $RELEASE_BRANCH is back on $(git rev-parse --short "$CUT"), $CUT_IS. Cut again with --at $CUT to merge the release onto the head as it is then."
  fi
  printf '%s moved past %s before the push took: the release is merged onto its new head and pushed again.\n' "$RELEASE_BRANCH" "$(git rev-parse --short "$TIP")"
done

# Tagged only now, so a refused cut leaves no local tag to refuse the next attempt by name.
if [ "$RELEASE_BRANCH" = main ]; then
  git tag "$TAG" "$RELEASE"
  [ "$(git rev-parse "$TAG^{commit}")" = "$RELEASE" ] || die "tag $TAG does not point at the release commit"
fi
if [ "$PUSH" -eq 1 ]; then
  [ "$RELEASE_BRANCH" = dev ] || git push -q origin "$TAG"
  PUSHED="pushed to origin"
else
  PUSHED="NOT pushed — run: git push origin $RELEASE_BRANCH$([ "$RELEASE_BRANCH" = dev ] || printf ' && git push origin %s' "$TAG")"
fi
RIDES=''
if [ "$RODE" -gt 0 ]; then
  RIDES="
  $RELEASE_BRANCH landed $RODE commit(s) past $(git rev-parse --short "$CUT") $DURING, so the
  release commit is merged onto it as $(git rev-parse --short "$LANDED"), which folds their fragments into [$NEW]
  too."
  [ "$RELEASE_BRANCH" = dev ] || RIDES="$RIDES A deploy that builds the branch head carries those landings, which this cut's suite did not run;
  the next cut's suite does."
fi
if [ "$RELEASE_BRANCH" = dev ]; then
  DEPLOYS="Not tagged yet. The push deploys forge-dev (.github/workflows/deploy-dev.yml);
  once https://forge-dev-api.sidcorp.co/api/version serves $LANDED:
    git tag $TAG $LANDED && git push origin $TAG"
else
  DEPLOYS="No workflow builds from this tag. core and web reach forge-beta through their
  own Coolify deploy, which this script does not trigger."
fi

cat <<EOF

  cut $TAG  ($(git rev-parse --short "$RELEASE"))
  $FOLDED fragment(s) written into [$NEW] - $DATE and deleted
  $(printf '%s' "${#VERSION_JSON_FILES[@]}") version file(s) at $NEW$([ -z "$UNTAGGED" ] || printf '\n  takes %s, which %s carried with no tag: its entries are folded into [%s] and its section removed' "$UNTAGGED" "$RELEASE_BRANCH" "$NEW")
  $PUSHED$RIDES

  $DEPLOYS
EOF
