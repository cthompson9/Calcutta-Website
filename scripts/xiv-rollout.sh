#!/usr/bin/env bash
# Run from the project root in Replit Shell. Preview, approval and execution
# are separate invocations. Reuse the same preview ID for an execution retry.
set -eu
case "${1:-}" in
  migrate|preview) test "$#" = 1 ;;
  approve|execute) test "$#" = 2 ;;
  *) echo "Expected migrate, preview, approve ID or execute ID" >&2; exit 2 ;;
esac
test -n "${PRODUCTION_DATABASE_URL:-}"
test "$PRODUCTION_DATABASE_URL" != "${DATABASE_URL:-}"
export DATABASE_URL="$PRODUCTION_DATABASE_URL"
export CALCUTTA_AGENT_ENABLED=true CALCUTTA_AGENT_TENANT=thecalcutta CALCUTTA_AGENT_PUBLIC_RESULTS=true
exec pnpm --filter @workspace/api-server exec tsx src/scripts/activateCfp.ts "$1" "$CALCUTTA_AGENT_TENANT" "${2:-}"
