import { invariant, type Distribution, type TeamId } from './contracts';
import { expectedShares } from './valuation';
/** Canonical JSON for content addressing; caller supplies crypto hash implementation.
 * Never serialize callbacks, Date objects, undefined, or nonfinite values as evidence. */
export function canonicalJson(v: unknown): string {
    if (v === null || typeof v === 'string' || typeof v === 'boolean')
        return JSON.stringify(v);
    if (typeof v === 'number') {
        invariant(Number.isFinite(v), 'Invalid hash number');
        return JSON.stringify(v);
    }
    if (Array.isArray(v))
        return '[' + v.map(canonicalJson).join(',') + ']';
    invariant(typeof v === 'object' && v !== null && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null), 'Non-JSON snapshot input');
    const r = v as Record<string, unknown>;
    return '{' + Object.keys(r).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(r[k])).join(',') + '}';
}
export type SnapshotKey = {
    poolId: number;
    actualsHash: string;
    marketHash: string;
    modelHash: string;
    rulesHash: string;
    engineVersion: string;
};
export type Candidate = {
    key: SnapshotKey;
    distribution: Distribution;
    teamIds: readonly TeamId[];
    quality: {
        converged: boolean;
        fatalReasons: readonly string[];
        warnings: readonly string[];
    };
};
/** Pure publication gate, not the persistence transaction. Caller must enforce a
 * pool-scoped compare-and-swap on current inputs and the official mark atomically. */
export function preparePublication(candidate: Candidate, current: SnapshotKey) {
    invariant(Number.isSafeInteger(candidate.key.poolId) && candidate.key.poolId > 0, 'Invalid pool');
    invariant(canonicalJson(candidate.key) === canonicalJson(current), 'Candidate inputs are superseded');
    invariant(candidate.quality.converged && candidate.quality.fatalReasons.length === 0, 'Candidate did not pass quality gates');
    const expected = expectedShares(candidate.distribution, candidate.teamIds);
    invariant(expected.shares !== null, 'No expected shares');
    return { key: candidate.key, shares: expected.shares, quality: candidate.quality };
}
