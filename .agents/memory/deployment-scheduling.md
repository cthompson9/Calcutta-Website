---
name: Scheduled background sports refreshes
description: Automatic sports/MTM database work is restricted to specific New York times, not recurring database polling.
---

Automatic background sports refreshes may start only at **1:00 AM daily**, and
additionally **Sunday 5:00 PM and 8:10 PM**, America/New_York local time,
DST aware. Use in-memory time scheduling, with no database checks to decide
whether a scheduled time is due, idle status writes, or idle heartbeats.
Apply the same restriction to every enabled automatic sport, retaining its
eligibility. Visitor/MCP requests, commissioner manual actions and necessary
startup migrations are explicitly exempt. Do not alter hosting capacity or
other projects to implement this policy.

**Why:** The user requested database queries only at these scheduled times to
reduce unattended production database costs.

**How to apply:** No immediate startup refresh or off-schedule catch-up. Recover
missed, failed and interrupted work at the next slot. Deduplicate by local date
and time, including the repeated fall-back 1 AM. A scheduled job can finish and
maintain its necessary active leases after its start minute; do not create an
idle lease-renewal loop.

Every scheduled NFL refresh must inspect complete results and persisted pending
MTM work, even when the old game-window gate would skip a 1 AM run or Actuals
are unchanged. Preserve content-based revision coalescing, existing
reconciliation/recalculation authority, durable locks and publication checks.
Do not delete historical data.

**Why:** Late and overnight finals and interrupted pricing work must not be
missed when frequent polling is removed.

**How to apply:** GitHub Actions remains manual recovery, not an additional
automatic timer. Keep full MTM work on a runtime that supports durable active
jobs; do not switch hosting type or size without separate authorization.