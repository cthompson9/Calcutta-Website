# NFL refresh workflow

The production API runs on the existing Reserved VM. Automatic NFL refreshes,
and MLB refreshes when enabled and season-eligible, start only at these
America/New_York local times:

- 1:00 AM every day.
- Sunday 5:00 PM and 8:10 PM.

The scheduler uses an in-memory timer and Intl timezone rules, not database
queries to check the clock. It performs no startup refresh, between-window
database checks, idle status writes, or automatic retry polling. Spring DST
changes the UTC execution times automatically; fall-back 1 AM executes once,
at its first occurrence.

Only a scheduled minute can dispatch work. A restart during that minute may
dispatch, but a unique per-sport/season/local-slot audit claim in the existing
refresh state table prevents replay. A restart outside a slot does not catch up
immediately. Failed, interrupted, or missed work waits for the next slot.
The claim is retained even on failure or crash, so no same-slot retry loop
can create duplicate promotions. No historical rows are removed.

At every NFL slot, a complete season results/standings refresh replaces the old
today-only, post-kickoff gate. Overnight finals and corrections are therefore
checked even at 1 AM with no games today. After actuals commit, reconciliation
and revision-based durable MTM request recovery run even if actuals did not
change. Completed revisions coalesce; failed/interrupted requests retry through
the existing leased, validated pipeline.

Enabled MLB keeps its existing pool, sport, year and September 15–November 15
eligibility. It uses the same slots, checks recent dates even outside live-game
windows, and retains bounded historical discovery and its existing refresh
lease. An incomplete historical backfill may require multiple scheduled slots.

Already-started refreshes may finish after the scheduled minute. Database lock
checks and MTM lease heartbeats exist only for active work, not as idle checks
between runs. An exceptionally long active refresh suppresses overlap; work
missed during it waits for the next slot.

The GitHub Actions workflow at `.github/workflows/refresh.yml` is retained for
manual recovery dispatches. It is not the production timer. A manual dispatch
calls:

```sh
POST /api/jobs/refresh
Authorization: Bearer <JOB_RUNNER_SECRET>
{"job":"standings","sport":"NFL","competition":"NFL_REGULAR_SEASON","force":true}
```

The endpoint remains protected by `JOB_RUNNER_SECRET` and uses the same
database-owned refresh lock as the in-process poller.

## MTM authority and recovery

There is one production MTM recalculation authority: the current
`runMtmPipeline` flow. The poller does not run a legacy Tuesday/canonical
writer.

- Replayed or unchanged actuals do not start a simulation.
- A single new final with complete, policy-valid conditional evidence may use
  lightweight reconciliation.
- Multiple new finals, corrections, incomplete source data, weak or missing
  conditional evidence, or a reconciliation warning create a durable pending
  recalculation state and trigger the full current pipeline.
- Full recalculations promote only after the existing validation and lease
  checks succeed.
- Failed or interrupted runs leave the prior coherent current mark in place
  and retain pending state for retry at the next scheduled refresh.

Manual MTM recalculation suppresses intermediate actuals reconciliation and
performs one final validated promotion. Historical snapshots, valuation
versions, and publication safety rules are unchanged.

Visitor/MCP reads, commissioner manual actions, manual recovery dispatches,
and necessary startup migrations are not restricted by this background
schedule. Hosting capacity, frontend polling and MCP availability are unchanged.