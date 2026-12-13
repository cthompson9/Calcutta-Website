import { replay, enumerate, type WinModel } from '../../engine/bracket';
import { score, allocate, type Rule } from '../../engine/scoring';
import { calibrate, expandScores, expectedShares, type MarketConstraint, type ScoreModel } from '../../engine/valuation';
import { invariant, type Distribution, type Game } from '../../engine/contracts';
import { CFP_2026, CFP_POOL_POLICY, CFP_DEFAULT_RULES } from './config';
const teams = CFP_2026.teams.map(t => t.id);
/** Stored rows must be validated; no silent fallbacks for missing/inactive rules. */
export function parseCfpRules(rows: readonly {
    ruleName: string;
    ruleType: string | null;
    value: string | number | null;
    active: boolean;
    multiplier?: string | number | null;
    condition?: string | null;
    calculation?: string | null;
}[]): Rule[] {
    const active = rows.filter(r => r.active);
    invariant(active.length === CFP_DEFAULT_RULES.length, 'Incorrect CFP rule coverage');
    return CFP_DEFAULT_RULES.map(template => { const matching = active.filter(r => r.ruleName === template.id); invariant(matching.length === 1, 'Missing or duplicate CFP rule ' + template.id); const r = matching[0]!; invariant(r.ruleType === 'points' && r.value !== null && String(r.value).trim() !== '' && (r.multiplier == null || Number(r.multiplier) === 1) && r.condition == null && (r.calculation == null || r.calculation === 'points'), 'Unsupported CFP rule metadata'); const points = Number(r.value); invariant(Number.isFinite(points) && points >= 0, 'Invalid CFP points'); return { ...template, points }; });
}
export function actuals(finals: readonly Game[], rules: readonly Rule[]) { for (const g of finals)
    invariant(g.scoreA !== undefined && g.scoreB !== undefined, 'Actual finals require scores'); const r = replay(CFP_2026, finals); const awards = score(CFP_2026, rules, r); return { ...r, awards, earnedShares: allocate(teams, awards, CFP_POOL_POLICY, r.complete), provisionalShares: allocate(teams, awards, CFP_POOL_POLICY, r.complete, true) }; }
/** Commissioner-supplied validated model; no default fake market odds. */
export function valuation(input: {
    finals: readonly Game[];
    rules: readonly Rule[];
    winModel: WinModel;
    scoreModel: ScoreModel;
    markets: readonly MarketConstraint[];
    draws: number;
    seed: number;
}) {
    actuals(input.finals, input.rules);
    const paths = enumerate(CFP_2026, input.finals, match => { const p = input.winModel(match); invariant(p > 0 && p < 1, 'Unplayed matchup must retain both possible winners'); return p; }, 2048);
    const fit = calibrate(paths, input.markets, { exactSupport: true });
    const expanded = expandScores(fit.paths, input.scoreModel, input.draws, input.seed);
    const d: Distribution = { kind: input.finals.length === 11 ? 'exact' : 'hybrid', fullPayoutDistribution: true, scenarios: expanded.map(p => ({ id: p.id, probability: p.probability, outcome: p.outcome, shares: allocate(teams, score(CFP_2026, input.rules, p.outcome), CFP_POOL_POLICY, true) })) };
    return { distribution: d, expected: expectedShares(d, teams), calibration: { converged: fit.converged, sweeps: fit.sweeps, diagnostics: fit.diagnostics }, winnerPathCount: paths.length, scoreScenarioCount: expanded.length };
}
