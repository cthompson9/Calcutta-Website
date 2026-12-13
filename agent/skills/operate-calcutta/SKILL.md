---
name: operate-calcutta
description: Operate new-engine Calcutta competitions using authorized context, resources, scenario queries and preview/execute commands. Use for portfolio updates, auction operation, trades, diagnostics and settlement.
---
# Operating Calcutta

1. Resolve pool and subject using discovery and `get_context`. If ambiguous, ask for the missing identity rather than selecting a different pool. Use server-supplied IDs.
2. For a portfolio update, retrieve the current portfolio projection with realized, provisional, gross MTM, net MTM and changes. Quote the same revision/as-of throughout. If MTM is unavailable, say so.
3. For hypothetical outcomes, use `analyze_scenarios` with explicit predicate(s), subject and snapshot. For a future matchup include both participants. Never multiply marginal probabilities for correlated events or compute portfolio variance from team means. No recalculation is needed.
4. For bid or trade analysis, preview economics against an explicit assumed pot and signed positions. A bid or analysis is not a sale or approval. Do not fabricate a projected pot.
5. For a write, preview the command. Show exact entry, counterparties, allocation, integer cents, revision, expected effects and approval requirement. Obtain required authority via the server and execute with the same preview ID and idempotency key. Report the actual receipt or queued job ID, never claim completion from a preview.
6. For auction operations use existing nomination/sale transactions. The listener's explicit finalized sale recognition and review rules remain intact. No ordinary bid or ambiguous transcript records a sale.
7. For valuation diagnosis inspect current status and evidence; distinguish provider failures, stale actuals, infeasible targets, missing sample support and poor score-model quality. A commissioner can explicitly request a recalculation and inspect the job; no silent refresh.
8. For settlement, require terminal actuals, reconciled pool cents, signed ownership and approved trades, documented fees/reimbursements, zero-sum balances and explicit commissioner authorization. Produce instructions; do not initiate payment.

These are target product capabilities, not claims that all tools are deployed. Discover capabilities from the server and report unavailable operations.
