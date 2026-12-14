import { invariant, type Game } from '../../engine/contracts';
import type { ScorePair } from '../../engine/valuation';
/** Optional, approximate score model. Inputs must be independently estimated from
 * observed spreads/totals and calibrated score history before official use.
 * Positive margin favors side A. Discrete score weights are not trained here. */
export type MatchupScoreParameters = {
    total: number;
    marginA: number;
    sdA: number;
    sdB: number;
    correlation: number;
    maxScore: number;
};
export function conditionalScoreGrid(g: Game, p: MatchupScoreParameters): ScorePair[] {
    const { total, marginA, sdA, sdB, correlation, maxScore } = p;
    invariant(Number.isFinite(total) && total > 0 && Number.isFinite(marginA) && Math.abs(marginA) < total && Number.isFinite(sdA) && sdA > 0 && Number.isFinite(sdB) && sdB > 0 && Number.isFinite(correlation) && Math.abs(correlation) < 1 && Number.isSafeInteger(maxScore) && maxScore >= Math.ceil(total / 2) && maxScore <= 200, 'Invalid score model inputs');
    invariant(g.winner === g.a || g.winner === g.b, 'Conditional score grid requires a winner');
    const meanA = (total + marginA) / 2, meanB = (total - marginA) / 2;
    const rows: {
        a: number;
        b: number;
        logWeight: number;
    }[] = [];
    let maxLog = -Infinity;
    // A smooth bivariate discretized normal is a transparent baseline, not a claim
    // that football scores are Gaussian. Exclude impossible single-point team totals
    // only when a validated sport-specific scoring policy is available; this baseline
    // retains all nonnegative integer totals and requires backtesting before release.
    for (let a = 0; a <= maxScore; a++)
        for (let b = 0; b <= maxScore; b++) {
            if (a === b || (a > b ? g.a : g.b) !== g.winner)
                continue;
            const x = (a - meanA) / sdA, y = (b - meanB) / sdB;
            const logWeight = -(x * x - 2 * correlation * x * y + y * y) / (2 * (1 - correlation * correlation));
            rows.push({ a, b, logWeight });
            maxLog = Math.max(maxLog, logWeight);
        }
    invariant(Number.isFinite(maxLog), 'No score support');
    return rows.map(r => ({ a: r.a, b: r.b, weight: Math.exp(r.logWeight - maxLog) }));
}
