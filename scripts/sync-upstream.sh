#!/usr/bin/env bash
# Merge an upstream release into this fork, following LOCAL_FORK.md §六 / MERGE_PLAYBOOK.md §4.1.
#
#   scripts/sync-upstream.sh --check     # read-only: drift, predicted conflicts, overlap report
#   scripts/sync-upstream.sh            # do it: merge, re-derive the mechanical zone, regress
#
# Deliberately does NOT: bump the version, tag, push, build or deploy. Those are judgement calls
# (`local/<version>-<n>` requires a human to choose n) and the script only reminds you.
#
# The mechanical zone (`package.json`, `Cargo.toml`, `Cargo.lock`, `tauri.conf.json`,
# `gen/schemas/*.json`) is marked `merge=ours` in .gitattributes, which needs
# `merge.ours.driver` defined locally — this script sets it before merging.

set -euo pipefail

cd "$(dirname "$0")/.."

UPSTREAM_REMOTE="${UPSTREAM_REMOTE:-upstream}"
UPSTREAM_REF="${UPSTREAM_REF:-$UPSTREAM_REMOTE/main}"
MECHANICAL=(package.json src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/tauri.conf.json)
CHECK_ONLY=0
[[ "${1:-}" == "--check" ]] && CHECK_ONLY=1

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

git rev-parse --git-dir >/dev/null 2>&1 || fail "not a git repository"
git remote get-url "$UPSTREAM_REMOTE" >/dev/null 2>&1 ||
  fail "no '$UPSTREAM_REMOTE' remote; add it: git remote add $UPSTREAM_REMOTE https://github.com/qianyiai/KuroCat.git"

BRANCH="$(git rev-parse --abbrev-ref HEAD)"

say "① fetch $UPSTREAM_REMOTE"
git fetch "$UPSTREAM_REMOTE" --tags --prune

BASE="$(git merge-base "$UPSTREAM_REF" HEAD)"
read -r BEHIND AHEAD <<<"$(git rev-list --left-right --count "$UPSTREAM_REF...HEAD")"

say "② drift"
printf '  branch     : %s\n' "$BRANCH"
printf '  merge base : %s\n  upstream   : %s (%s commits we do not have)\n  ours       : %s (%s commits they do not have)\n' \
  "$(git log -1 --format='%h %s' "$BASE")" \
  "$(git log -1 --format='%h %s' "$UPSTREAM_REF")" "$BEHIND" \
  "$(git log -1 --format='%h %s' HEAD)" "$AHEAD"

if [[ "$BEHIND" == "0" ]]; then
  say "nothing to merge — HEAD already contains $UPSTREAM_REF"
  exit 0
fi

say "③ upstream commits coming in"
git log --oneline --no-decorate "$BASE..$UPSTREAM_REF" | sed 's/^/  /'

say "④ touched files (upstream) ∩ files we have modified"
git diff --name-only "$BASE" "$UPSTREAM_REF" >/tmp/sync-upstream-incoming.txt
git diff --name-only "$BASE" HEAD >/tmp/sync-upstream-ours.txt
OVERLAP="$(comm -12 <(sort /tmp/sync-upstream-incoming.txt) <(sort /tmp/sync-upstream-ours.txt))"
if [[ -z "$OVERLAP" ]]; then
  echo "  (none — every upstream file is untouched by us)"
else
  echo "$OVERLAP" | sed 's/^/  ! /'
  echo "  ^ these are the only files that can conflict; check each against the trade-off table"
fi

say "⑤ predicted conflicts (git merge-tree, working tree untouched)"
if git merge-tree --write-tree "$UPSTREAM_REF" HEAD >/tmp/sync-upstream-mt.txt 2>&1; then
  echo "  none"
  PREDICTED_CLEAN=1
else
  PREDICTED_CLEAN=0
  sed -n '2,$p' /tmp/sync-upstream-mt.txt | sed 's/^/  /'
fi

if [[ "$CHECK_ONLY" == "1" ]]; then
  say "--check only: nothing changed"
  [[ "$PREDICTED_CLEAN" == "1" ]] || echo "  a real merge would stop on the conflicts listed above"
  exit 0
fi

[[ -n "$(git status --porcelain)" ]] && fail "working tree is dirty; commit or stash first"

say "⑥ mechanical zone driver"
git config --local merge.ours.driver true
echo "  merge.ours.driver = true (see .gitattributes)"

say "⑦ merge $UPSTREAM_REF"
if ! git merge --no-edit "$UPSTREAM_REF"; then
  cat <<'EOF'
  merge stopped. Resolve by zone (LOCAL_FORK.md §6.1):
    B mechanical  : git checkout <upstream> -- <file>   (then re-stamp the version)
    C call sites  : keep our LOCAL-FORK line, take their surroundings
    D divergence  : follow the trade-off table, never by feel
  Then: git rerere status && git rerere diff   (make sure it remembered a *correct* answer)
EOF
  exit 1
fi

say "⑧ mechanical zone: take upstream's side, then re-stamp the version"
for f in "${MECHANICAL[@]}"; do
  if git cat-file -e "$UPSTREAM_REF:$f" 2>/dev/null; then
    git checkout "$UPSTREAM_REF" -- "$f"
    echo "  took theirs: $f"
  fi
done
# The app version is "upstream + 1 patch" (LOCAL_FORK item 11) — derive it, do not guess.
UP_VER="$(git show "$UPSTREAM_REF:package.json" | grep -m1 '"version"' | sed -E 's/.*"version": *"([^"]+)".*/\1/')"
MAJOR="${UP_VER%%.*}"; REST="${UP_VER#*.}"; MINOR="${REST%%.*}"; PATCH="${REST#*.}"
LOCAL_VER="$MAJOR.$MINOR.$((PATCH + 1))"
echo "  upstream $UP_VER -> local $LOCAL_VER (re-stamp package.json / tauri.conf.json / Cargo.toml)"
echo "  ^ left for you to write: the version is a deliberate release decision, not a side effect"

say "⑨ regression (Rust → TS → locks)"
( cd src-tauri && cargo test --offline --lib )
npm run build
node --test scripts/test-*.mjs
( cd orca-plugin/kurocat-bridge && orca plugin test . && orca plugin validate . )

cat <<'EOF'

done. Still yours to do:
  git commit                      # the merge commit's message should name the upstream tip
  git tag local/<version>-<n>     # n = next local build of that version
  git push origin <branch>        # only when you mean to publish
  build + sign + ditto            # only when you mean to ship
EOF
