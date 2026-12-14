import assert from "node:assert/strict";
import test from "node:test";
import { mtmPipelineTestUtils as api } from "./mtmPipeline.ts";

const outcomes = ["no_playoffs", "wild_card", "divisional", "conference", "sb_loss", "sb_win"];
const stages = ["berth", "divisional", "conference", "sb_berth", "sb_win"];
const at = new Date("2026-12-07T03:30:43Z");
const config = {
  sim: { pricing_policy: "reference-mark-power-v1", calibration_tolerance: .05 },
  kalshi: { series: {
    win_totals: "KXNFLWINS", stage_of_elimination: "KXNFLSTAGEOFELIM",
    playoff_qualifier: "KXNFLPLAYOFF",
  } },
};

function quotes() {
  return [{
    team: "LAC", series: "KXNFLWINS", fetchedAt: at,
    market: { ticker: "KXNFLWINS-27LAC-1", floor_strike: 1, status: "finalized", result: "yes" },
  }, {
    team: "LAC", series: "KXNFLPLAYOFF", fetchedAt: at,
    market: { ticker: "KXNFLPLAYOFF-27-LAC", status: "active", yes_bid: 0, yes_ask: 10, last_price: 1 },
    resolvedReference: { referencePrice: .01, selectionMethod: "last_in_book" },
  }, ...["WC", "DIV", "CONF", "FL", "FW"].map((suffix) => ({
    team: "LAC", series: "KXNFLSTAGEOFELIM", fetchedAt: at,
    market: { ticker: `KXNFLSTAGEOFELIM-27LAC-${suffix}`, status: "active", yes_bid: 0, yes_ask: 10 },
    resolvedReference: { referencePrice: .01, selectionMethod: "bid_plus_cent" },
  }))];
}
const derive = raw => api.deriveQuoteState(config, [{ code: "LAC", name: "Los Angeles Chargers" }], raw, at);

test("stale last, bid-plus-cent, carried active and zero endpoints never become settlements", () => {
  for (const [method, price] of [
    ["last_in_book", .01], ["bid_plus_cent", .01], ["carried_forward", .05],
    ["last_in_book", 0], ["bid_plus_cent", 1],
  ]) {
    const raw = quotes();
    raw[1].resolvedReference = { referencePrice: price, selectionMethod: method };
    raw[1].market.updated_time = "2020-01-01T00:00:00Z";
    const original = structuredClone(raw);
    const result = derive(raw);
    assert.equal(result.elimination.LAC.no_playoffs, 1 - price);
    assert.deepEqual(result.eliminationFixedFacts.LAC, {});
    assert.deepEqual(result.eliminationSettlementEvidence.LAC, {});
    assert.deepEqual(raw, original);
  }
});

test("verified qualifier settlement is complemented and propagated with evidence", () => {
  for (const marketResult of ["yes", "no"]) {
    const raw = quotes();
    raw[1].market.status = "finalized";
    raw[1].market.result = marketResult;
    raw[1].resolvedReference = {
      selectionMethod: "settlement", referencePrice: marketResult === "yes" ? 1 : 0,
      referenceSourceSnapshotId: 342, referenceAcceptedAt: at.toISOString(),
    };
    const derived = derive(raw);
    assert.equal(derived.eliminationFixedFacts.LAC.no_playoffs, true);
    assert.equal(derived.elimination.LAC.no_playoffs, marketResult === "yes" ? 0 : 1);
    assert.equal(derived.eliminationSettlementEvidence.LAC.no_playoffs.complement, true);
    assert.equal(derived.eliminationSettlementEvidence.LAC.no_playoffs.market_result, marketResult);
    assert.equal(derived.eliminationSettlementEvidence.LAC.no_playoffs.ticker, raw[1].market.ticker);
  }
});

test("stage settlement without a resolved reference is still a verified engine fact", () => {
  const raw = quotes();
  delete raw[2].resolvedReference;
  raw[2].market = { ticker: raw[2].market.ticker, status: "determined", result: "no" };
  const derived = derive(raw);
  assert.equal(derived.elimination.LAC.wild_card, 0);
  assert.equal(derived.eliminationFixedFacts.LAC.wild_card, true);
  assert.equal(derived.eliminationSettlementEvidence.LAC.wild_card.value, 0);
});

test("carried verified settlements preserve provenance, unlike carried active prices", () => {
  const raw = quotes();
  raw[1].resolvedReference = {
    referencePrice: 0, selectionMethod: "carried_forward",
    referenceSourceSnapshotId: 341, referenceAcceptedAt: at.toISOString(),
    selectionReason: [{ code: "carried_forward_prior_mark", sourceSelectionMethod: "settlement" }],
  };
  const derived = derive(raw);
  assert.equal(derived.eliminationFixedFacts.LAC.no_playoffs, true);
  assert.equal(derived.eliminationSettlementEvidence.LAC.no_playoffs.source_snapshot_id, 341);
  assert.equal(derived.eliminationSettlementEvidence.LAC.no_playoffs.selection_method, "carried_forward");
});

test("a reference disagreeing with an actual settlement fails as data integrity", () => {
  const raw = quotes();
  raw[1].market.status = "finalized";
  raw[1].market.result = "yes";
  assert.throws(() => derive(raw), /Data-integrity error.*verified settlement/);
});

function candidate() {
  const effective = Object.fromEntries(stages.map(s => [s, 0]));
  const original = Object.fromEntries(outcomes.map(s => [s, s === "no_playoffs" ? .99 : .01]));
  const state = { realized: { LAC: { wins: 1 } }, elimination_quotes: { LAC: original } };
  const audit = {
    original_exclusive_targets: structuredClone(original), effective_reach_targets: effective,
    effective_exclusive_targets: Object.fromEntries(outcomes.map(s => [s, s === "no_playoffs" ? 1 : 0])),
    fixed_reach: Object.fromEntries(stages.map(s => [s, true])),
  };
  const engine = {
    model: { name: "reference-mark-power-v1" },
    projections: { LAC: { p_stage: effective } },
    calibration: stages.map(s => ({ metric: s, team: "LAC", target_probability: 0,
      simulated_probability: 0, tolerance: .05 })),
    diagnostics: { playoff_target_adjustments: { teams: { LAC: audit } } },
  };
  return { engine, state };
}

test("publication compares against effective zero targets, not preserved positive raw prices", () => {
  const { engine, state } = candidate();
  assert.equal(api.validateFinalPlayoffMarketQuality(engine, state, config).error, null);
  engine.calibration[0].target_probability = .01;
  assert.match(api.validateFinalPlayoffMarketQuality(engine, state, config).error, /effective-target integrity/);
});

test("fixed facts are exact, even if a changed final value is inside calibration tolerance", () => {
  const { engine, state } = candidate();
  engine.calibration[0].simulated_probability = .001;
  assert.match(api.validateFinalPlayoffMarketQuality(engine, state, config).error, /fixed probability changed/);
});

test("reference-policy output cannot omit the effective-target audit", () => {
  const { engine, state } = candidate();
  delete engine.diagnostics.playoff_target_adjustments;
  assert.match(api.validateFinalPlayoffMarketQuality(engine, state, config).error, /missing effective target audit/);
});

test("downstream audits detect changed evidence and cannot waive unrelated failures", () => {
  const { engine, state } = candidate();
  state.elimination_quotes.LAC.sb_win = .02;
  assert.match(api.validateFinalPlayoffMarketQuality(engine, state, config).error, /original quote changed/);
  const second = candidate();
  second.engine.calibration[2].simulated_probability = .2;
  assert.match(api.validateFinalPlayoffMarketQuality(second.engine, second.state, config).error, /exceeds tolerance/);
});
