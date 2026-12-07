# Playoff feasibility and market targets

The canonical reference-mark engine applies mathematical facts **before**
exclusive-outcome and league-wide power normalization. Original quotes and
reference-selection provenance remain unchanged.

- An exact qualification infeasibility proof fixes missing playoffs to one and
  all five playoff outcomes to zero.
- An exact nonqualification infeasibility proof fixes berth reach to one. Only a
  guaranteed top seed fixes divisional reach via the bye; neither fixes a later
  playoff win.
- These proofs implement the simulator's **wins/random-tiebreak** model, not
  official NFL head-to-head tiebreak rules. They use realized wins and every
  remaining canonical regular-season game, not sampled qualification frequencies.
- Missing/unsupported proof inputs or an exhausted proof budget produce
  `unknown`, not elimination or clinching. Existing targeted sampling and
  fail-closed calibration remain in effect.
- Verified settlements are separate facts. A verified final result conflicting
  with a schedule proof fails as a data-integrity error.

## Input and audit contract

The API exports `elimination_quotes` unchanged, plus
`elimination_fixed_facts` and `elimination_settlement_evidence`. A numeric
endpoint, old Last, bid-plus-cent, or carried active quote is not a settlement.
Qualifying YES/NO settlements are complemented into missing-playoffs facts.

`diagnostics.playoff_target_adjustments.teams` records each team's original
exclusive and cumulative targets, effective inputs and final targets, fixed
reach stages, verified settlement provenance, proof evidence identity, and
informational override reason. The source state retains the realized results,
division membership and remaining schedule underlying that evidence identity.
No historical row is rewritten.

Calibration metrics and projections use the effective targets. The API validates
that calibration targets agree with the audit and that fixed probabilities are
exact, even inside the normal calibration tolerance. It separately preserves the
existing completeness, win calibration, playoff calibration, ESS, maximum weight,
conditional precision, quote freshness and pool-conservation gates.

## Non-publishing replay

`engine/replay_playoff_feasibility.py` reads a local JSON object containing
`state`, `config`, and optionally `id`. It has no database or publication calls:

```sh
PYTHONHASHSEED=0 python mtm/engine/replay_playoff_feasibility.py \
  --capture .local/replay/captured.json --out .local/replay/result.json
```

Use original entry order to restore JSONB-sorted team/division dictionaries.
For old captures missing settlement metadata, verify settlements from the
associated immutable captured quotes before treating a replay as authoritative.
A successful numerical replay is not permission to publish a historical mark:
new production attempts still need current evidence and a complete capture
manifest.

Regression suites include exhaustive independent qualification and
nonqualification oracles, settled contradictions, clinching, active endpoints,
multiple eliminations, feasible rare events, unknown proofs, legal bracket
inventories, pool conservation, and audit consistency.
