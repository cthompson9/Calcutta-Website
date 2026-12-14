#!/usr/bin/env bash
# Validate a private public-schema-only pg_dump and stage it on the XIV branch.
# Never switch the deployment workspace branch or use its index.
set -euo pipefail
umask 077
dump=${1:?provide schema-only dump}
branch=codex/calcutta-xiv-agent-first
base=$(git rev-parse "origin/$branch")
grep -q '^-- PostgreSQL database dump complete' "$dump"
grep -q '^CREATE TABLE public.calcuttas ' "$dump"
grep -q '^CREATE TABLE public.mtm_snapshot ' "$dump"
if grep -Eiq '^(COPY |INSERT |GRANT |REVOKE |CREATE (USER|ROLE|SERVER|FOREIGN|SUBSCRIPTION)|ALTER .* OWNER TO )|postgres(ql)?://|https?://|BEGIN .*PRIVATE KEY|password[[:space:]]*=' "$dump"; then
  echo 'Unexpected data or restricted definitions. Review locally.'
  exit 1
fi
export GIT_INDEX_FILE
GIT_INDEX_FILE=$(mktemp -d)/index
git read-tree "$base"
blob=$({
  date -u -r "$dump" '+-- Calcutta production schema baseline captured %F UTC via pg_dump --schema-only.'
  cat "$dump"
} | git hash-object -w --stdin)
git update-index --add --cacheinfo "100644,$blob,reference/schema-baseline.sql"
tree=$(git write-tree)
commit=$(git commit-tree "$tree" -p "$base" -m "Refresh production public schema baseline for XIV rehearsal")
git diff --stat "$base" "$commit"
git push origin "$commit:refs/heads/$branch"
