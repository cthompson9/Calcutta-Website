---
name: Joint market calibration
description: Boundary between schedule-feasible win fitting and playoff-market path calibration.
---

Regular-season win ladders must first be projected through the fixed game schedule, because independent team ladders can imply a league win total that exceeds the no-tie schedule inventory. Validate the analytic rating fit against the raw ladders within the published per-game tolerance.

Playoff-market calibration then reweights complete joint paths. Its weighted regular-season frequencies are posterior shifts caused by playoff evidence, not a second target that can always equal the raw win ladders.

Publication audits must keep prefit rating expectations distinct from final
weighted probabilities. Final playoff achieved values come from weighted
calibration metrics, never legacy projection fields. Win publication requires
both the weighted-average and worst-team absolute residual to pass the same
tolerance; status, gate result, and error must derive from that one decision.

**Why:** The 2026 ladders implied roughly 274 wins against a 272-win no-tie path inventory. Jointly forcing raw or exact team win totals with every playoff marginal produced infeasible constraints or oscillating calibration.

**How to apply:** Keep verified settled 0/1 playoff constraints, stage residuals, ESS, and conditional-quality gates strict. Persist requested run identity before computation and retain available final candidate diagnostics on failure without publishing candidate rows. Recover sparse feasible positive playoff targets with deterministic, valid support columns; do not lower tolerances, center away path economics, or force an impossible raw win-total sum.

Late-season support must use a general schedule-feasibility check for every low-support positive-target team, not a team-specific or greedy rival-loss heuristic. Keep even tiny feasible positive targets positive, use low-prior legal proposal paths, and retain all publication checks.

**Why:** The user explicitly requested generalization after repeated failures across virtually eliminated teams. Winning out and greedily choosing rival losses can miss a feasible wildcard path. A positive berth hit from another team's proposal does not prove support for deeper rounds.

**How to apply:** Distinguish a lack of sampled support from proven elimination under the simulator's wins/random-tiebreak model; never claim that model implements official NFL tiebreaks. Preserve settled zero weights and jointly respect the existing final win-probability and playoff bands after support recovery. For a frozen production replay, restore team and division order from the entry array: PostgreSQL JSONB reorders object keys and changes seeded sampling.

Mathematical elimination or clinching overrides conflicting **unsettled** prices before normalization. An eliminated team's missing-playoffs probability is exactly one and every playoff outcome exactly zero. A clinch fixes only the proven cumulative stages; it does not fix subsequent wins.

**Why:** The user explicitly asked to trust mathematical feasibility over stale last trades, bid-plus-cent, carried prices, or epsilon-adjusted zeros, rather than abort a league refresh for an impossible active target.

**How to apply:** Keep captured quotes and selection methods immutable and audit original versus effective targets with their proof and override reason. Pass verified settlement metadata separately; a settlement contradicting a proof is a data-integrity failure, not an override. Unknown feasibility or finite-sample zero hits cannot justify elimination. Effective targets and exact facts must survive downstream validation without relaxing calibration, ESS, legal brackets, or pool conservation.

An offline schedule-feasible rating candidate must preserve raw market targets
as evidence and report fitted expectations as explicit adjustments. Numerical
convergence does not imply market compatibility: schedule components conserve
one win per game independently, and relative rating levels between disconnected
components remain unidentified.

**Why:** Accepted team targets can demand more aggregate wins than the remaining
schedule permits, so an exact-target solver can plateau even when its numerical
work is sound.

**How to apply:** Keep this candidate separately identifiable and review-only
until a later replay stage explicitly integrates it. Use accepted evidence
confidence only when complete; otherwise label equal weighting rather than
inventing confidence.