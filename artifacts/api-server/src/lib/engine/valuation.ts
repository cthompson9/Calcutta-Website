import { invariant, finiteNonnegative, sum, type Distribution, type Path, type WeightedPayout, type TeamId, type Game } from './contracts';
export type Predicate = (path: Path) => boolean;
export type MarketConstraint = {
    id: string;
    target: number;
    lower?: number;
    upper?: number;
    reliability: number;
    predicate: Predicate;
};
/** KL projection with quadratic soft penalty on deviations from bid/ask bands.
 * Coordinate descent in the dual: each coordinate is a monotone scalar root.
 * Actuals determine legal support before this step; unsupported sampled events
 * are distinguished from provably impossible events by the caller. */
export function calibrate(paths: readonly Path[], constraints: readonly MarketConstraint[], options: {
    exactSupport: boolean;
    penalty?: number;
    maxSweeps?: number;
    tolerance?: number;
}) {
    const penalty = options.penalty ?? 100, maxSweeps = options.maxSweeps ?? 200, tolerance = options.tolerance ?? 1e-8;
    invariant(paths.length > 0 && paths.every(p => finiteNonnegative(p.probability)) && Math.abs(sum(paths.map(p => p.probability)) - 1) < 1e-8, 'Invalid prior');
    invariant(penalty > 0 && Number.isFinite(penalty) && Number.isInteger(maxSweeps) && maxSweeps > 0 && tolerance > 0, 'Invalid solver options');
    const ids = new Set<string>();
    const rows = constraints.map(c => { const lo = c.lower ?? c.target, hi = c.upper ?? c.target; invariant(!ids.has(c.id) && Number.isFinite(c.target) && 0 <= lo && lo <= c.target && c.target <= hi && hi <= 1 && Number.isFinite(c.reliability) && c.reliability > 0, 'Invalid constraint'); ids.add(c.id); const hit = paths.map(p => c.predicate(p)); const support = sum(paths.map((p, i) => hit[i] ? p.probability : 0)); return { c, lo, hi, hit, support, canHit: paths.some((p, i) => p.probability > 0 && hit[i]), canMiss: paths.some((p, i) => p.probability > 0 && !hit[i]), theta: 0 }; });
    const weights = paths.map(p => p.probability);
    let converged = false, sweeps = 0;
    for (; sweeps < maxSweeps; sweeps++) {
        let maxDelta = 0;
        for (const r of rows) {
            if (!r.canHit || !r.canMiss)
                continue;
            const p = sum(weights.map((w, i) => r.hit[i] ? w : 0));
            const clamp = (x: number) => Math.max(1e-15, Math.min(1 - 1e-15, x));
            const logit = Math.log(clamp(p) / (1 - clamp(p))) - r.theta;
            const logistic = (v: number) => v >= 0 ? 1 / (1 + Math.exp(-v)) : Math.exp(v) / (1 + Math.exp(v));
            const strength = penalty * r.c.reliability;
            // Dual optimum theta = strength * (nearest allowed probability - current probability).
            let low = -strength, high = strength;
            for (let k = 0; k < 55; k++) {
                const mid = (low + high) / 2, q = logistic(logit + mid), target = Math.max(r.lo, Math.min(r.hi, q));
                if (mid + strength * (q - target) > 0)
                    high = mid;
                else
                    low = mid;
            }
            const next = (low + high) / 2, delta = next - r.theta;
            r.theta = next;
            maxDelta = Math.max(maxDelta, Math.abs(delta));
            const q = logistic(logit + next);
            invariant(p > 0 && p < 1, 'Calibration lost numerical support');
            for (let i = 0; i < weights.length; i++)
                weights[i]! *= r.hit[i] ? q / p : (1 - q) / (1 - p);
        }
        if (maxDelta < tolerance) {
            converged = true;
            sweeps++;
            break;
        }
    }
    const total = sum(weights);
    invariant(Number.isFinite(total) && total > 0, 'Calibration failed');
    const calibrated = paths.map((p, i) => ({ ...p, probability: weights[i]! / total }));
    return { paths: calibrated, converged, sweeps, diagnostics: rows.map(r => { const achieved = sum(calibrated.map((p, i) => r.hit[i] ? p.probability : 0)); return { id: r.c.id, target: r.c.target, achieved, residual: achieved - r.c.target, outsideBand: Math.max(r.lo - achieved, achieved - r.hi, 0), status: !r.canHit && r.lo > 0 ? (options.exactSupport ? 'impossible' : 'missing_sample_support') : !r.canMiss && r.hi < 1 ? (options.exactSupport ? 'contradicts_certain_outcome' : 'missing_sample_support') : 'evaluated' }; }) };
}
export type ScorePair = {
    a: number;
    b: number;
    weight: number;
};
export type ScoreModel = (game: Game) => readonly ScorePair[];
/** Exact winner path mass is preserved; score draws only model residual score uncertainty. */
export function expandScores(paths: readonly Path[], scoreModel: ScoreModel, draws: number, seed: number): Path[] {
    invariant(Number.isSafeInteger(draws) && draws > 0 && Number.isSafeInteger(seed), 'Invalid sampling configuration');
    let state = seed >>> 0;
    function random() { state = (state + 0x6D2B79F5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
    const cache = new Map<string, {
        pair: ScorePair;
        cum: number;
    }[]>();
    const result: Path[] = [];
    for (const p of paths) {
        const hasUnknown = p.outcome.games.some(g => g.scoreA === undefined || g.scoreB === undefined);
        const n = hasUnknown ? draws : 1;
        for (let j = 0; j < n; j++) {
            const games = p.outcome.games.map(g => { if (g.scoreA !== undefined && g.scoreB !== undefined)
                return g; const k = JSON.stringify([g.slotId, g.number, g.a, g.b, g.winner]); let dist = cache.get(k); if (!dist) {
                const pairs = scoreModel(g);
                invariant(pairs.length > 0 && pairs.every(v => Number.isSafeInteger(v.a) && Number.isSafeInteger(v.b) && v.a >= 0 && v.b >= 0 && v.a !== v.b && (v.a > v.b ? g.a : g.b) === g.winner && finiteNonnegative(v.weight)), 'Invalid conditional score model');
                const total = sum(pairs.map(v => v.weight));
                invariant(total > 0 && Number.isFinite(total), 'Empty score support');
                let acc = 0;
                dist = pairs.filter(v => v.weight > 0).map(pair => ({ pair, cum: acc += pair.weight / total }));
                cache.set(k, dist);
            } const u = random(); const selected = (dist.find(v => u < v.cum) ?? dist[dist.length - 1]!)!.pair; return { ...g, scoreA: selected.a, scoreB: selected.b }; });
            result.push({ id: `${p.id}:${j}`, probability: p.probability / n, outcome: { ...p.outcome, games } });
        }
    }
    return result;
}
export function validateDistribution(d: Distribution, teams: readonly TeamId[]) { invariant(teams.length > 0 && new Set(teams).size === teams.length, 'Invalid team universe'); const ids = new Set<string>(); invariant(d.scenarios.length > 0, 'Empty distribution'); for (const s of d.scenarios) {
    invariant(!ids.has(s.id) && finiteNonnegative(s.probability), 'Invalid scenario');
    ids.add(s.id);
    invariant(Object.keys(s.shares).length === teams.length && teams.every(t => Object.hasOwn(s.shares, t) && finiteNonnegative(s.shares[t]!)) && Math.abs(sum(Object.values(s.shares)) - 1) < 1e-8, 'Scenario does not conserve pool');
} invariant(Math.abs(sum(d.scenarios.map(s => s.probability)) - 1) < 1e-8, 'Scenario mass does not sum to one'); }
export function expectedShares(d: Distribution, teams: readonly TeamId[], filter?: (s: WeightedPayout) => boolean) { validateDistribution(d, teams); const rows = filter ? d.scenarios.filter(filter) : d.scenarios; const mass = sum(rows.map(s => s.probability)); if (mass === 0)
    return { probability: 0, shares: null }; return { probability: mass, shares: Object.fromEntries(teams.map(t => [t, sum(rows.map(s => s.probability * s.shares[t]!)) / mass])) }; }
/** Signed shares are aggregated at scenario level; preserves correlation between assets. */
export function portfolio(d: Distribution, teams: readonly TeamId[], positions: Readonly<Record<TeamId, number>>, pot: number, cost: number, filter?: (s: WeightedPayout) => boolean) { validateDistribution(d, teams); invariant(Number.isFinite(pot) && pot >= 0 && Number.isFinite(cost) && Object.entries(positions).every(([t, v]) => teams.includes(t) && Number.isFinite(v)), 'Invalid portfolio'); const rows = (filter ? d.scenarios.filter(filter) : d.scenarios).filter(s => s.probability > 0).map(s => ({ p: s.probability, net: pot * sum(teams.map(t => (positions[t] ?? 0) * s.shares[t]!)) - cost })); const mass = sum(rows.map(r => r.p)); if (!mass)
    return { probability: 0, mean: null, risk: null }; const mean = sum(rows.map(r => r.p * r.net)) / mass; if (!d.fullPayoutDistribution)
    return { probability: mass, mean, risk: null }; rows.sort((a, b) => a.net - b.net); const quantile = (q: number) => { let acc = 0; for (const r of rows) {
    acc += r.p;
    if (acc >= q * mass)
        return r.net;
} return rows[rows.length - 1]!.net; }; return { probability: mass, mean, risk: { min: rows[0]!.net, max: rows[rows.length - 1]!.net, p25: quantile(.25), median: quantile(.5), p75: quantile(.75), probabilityOfProfit: sum(rows.filter(r => r.net > 0).map(r => r.p)) / mass, variance: sum(rows.map(r => r.p * (r.net - mean) ** 2)) / mass } }; }
