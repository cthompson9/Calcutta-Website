import { invariant, finiteNonnegative, sum, type Competition, type Game, type Outcome, type TeamId } from './contracts';
export type Rule = {
    id: string;
    points: number;
    pool?: string;
} & ({
    kind: 'bye';
    stage: string;
} | {
    kind: 'advancement';
    stage: string;
} | {
    kind: 'event_win';
    stage?: string;
    multiplierMetric?: string;
} | {
    kind: 'series_sweep';
    stage?: string;
} | {
    kind: 'opponent_bounty';
    tag: string;
    selfIfChampion: boolean;
} | {
    kind: 'ranked_metric';
    metric: 'points_allowed' | 'points_scored';
    count: number;
    direction: 'asc' | 'desc';
} | {
    kind: 'starting_points';
});
export type Award = {
    ruleId: string;
    teamId: TeamId;
    points: number;
    pool: string;
    evidence: string[];
    status: 'earned' | 'provisional';
};
/** Scoring is pure; both actuals and hypothetical finals enter here. */
export function score(c: Competition, rules: readonly Rule[], o: Outcome): Award[] {
    const result: Award[] = [];
    const ids = new Set<string>();
    const teams = new Map(c.teams.map(t => [t.id, t]));
    const grouped = new Map<string, Game[]>();
    for (const g of o.games) {
        invariant(teams.has(g.a) && teams.has(g.b) && g.a !== g.b, 'Unknown event team');
        const v = grouped.get(g.slotId) ?? [];
        v.push(g);
        grouped.set(g.slotId, v);
    }
    const clinches: {
        game: Game;
        winner: TeamId;
        loser: TeamId;
        sweep: boolean;
    }[] = [];
    for (const s of c.slots) {
        const gs = grouped.get(s.id) ?? [];
        const last = gs[gs.length - 1];
        if (!last?.winner)
            continue;
        const win = gs.filter(g => g.winner === last.winner).length;
        if (win === (s.bestOf + 1) / 2)
            clinches.push({ game: last, winner: last.winner, loser: last.winner === last.a ? last.b : last.a, sweep: gs.every(g => g.winner === last.winner) });
    }
    for (const r of rules) {
        invariant(!ids.has(r.id) && finiteNonnegative(r.points), 'Invalid scoring rule');
        ids.add(r.id);
        const add = (teamId: TeamId, evidence: string[], points = r.points, status: Award['status'] = 'earned') => { invariant(teams.has(teamId) && finiteNonnegative(points), 'Invalid award'); result.push({ ruleId: r.id, teamId, points, pool: r.pool ?? 'main', evidence, status }); };
        switch (r.kind) {
            case 'starting_points':
                for (const t of c.teams)
                    add(t.id, [c.id]);
                break;
            case 'bye':
                for (const b of c.byes)
                    if (b.stage === r.stage)
                        add(b.team, [`bye:${b.stage}:${b.team}`]);
                break;
            case 'advancement':
                for (const cl of clinches)
                    if (cl.game.stage === r.stage)
                        add(cl.winner, [cl.game.id]);
                break;
            case 'event_win':
                for (const g of o.games)
                    if (g.winner && (!r.stage || g.stage === r.stage)) {
                        const factor = r.multiplierMetric ? g.metrics?.[r.multiplierMetric] : 1;
                        invariant(factor !== undefined && finiteNonnegative(factor), 'Missing multiplier metric');
                        add(g.winner, [g.id], r.points * factor);
                    }
                break;
            case 'series_sweep':
                for (const cl of clinches)
                    if (cl.sweep && (!r.stage || cl.game.stage === r.stage))
                        add(cl.winner, [cl.game.id]);
                break;
            case 'opponent_bounty':
                for (const cl of clinches)
                    if (teams.get(cl.loser)?.tags?.includes(r.tag))
                        add(cl.winner, [cl.game.id, cl.loser]);
                if (o.complete && r.selfIfChampion && o.champion && teams.get(o.champion)?.tags?.includes(r.tag))
                    add(o.champion, ['champion:' + o.champion]);
                break;
            case 'ranked_metric':
                {
                    invariant(Number.isSafeInteger(r.count) && r.count > 0, 'Invalid ranked award count');
                    const entries: {
                        team: TeamId;
                        value: number;
                        id: string;
                    }[] = [];
                    for (const g of o.games) {
                        if (g.scoreA === undefined || g.scoreB === undefined) {
                            if (o.complete)
                                throw new Error('Complete scoring requires score distributions');
                            continue;
                        }
                        const a = r.metric === 'points_allowed' ? g.scoreB : g.scoreA, b = r.metric === 'points_allowed' ? g.scoreA : g.scoreB;
                        entries.push({ team: g.a, value: a, id: g.id }, { team: g.b, value: b, id: g.id });
                    }
                    entries.sort((a, b) => (r.direction === 'asc' ? 1 : -1) * (a.value - b.value));
                    let remaining = r.count;
                    for (let i = 0; i < entries.length && remaining > 0;) {
                        let j = i + 1;
                        while (j < entries.length && entries[j]!.value === entries[i]!.value)
                            j++;
                        const allocated = Math.min(remaining, j - i);
                        for (const e of entries.slice(i, j))
                            add(e.team, [e.id], r.points * allocated / (j - i), o.complete ? 'earned' : 'provisional');
                        remaining -= allocated;
                        i = j;
                    }
                }
                break;
        }
    }
    return result;
}
export type PoolPolicy = {
    id: string;
    share: number;
    normalization: {
        kind: 'fixed';
        denominator: number;
    } | {
        kind: 'variable';
    };
};
/** Normalize per completed outcome, never divide mean points by mean denominator. */
export function allocate(teams: readonly TeamId[], awards: readonly Award[], policies: readonly PoolPolicy[], complete: boolean, includeProvisional = false): Record<TeamId, number> {
    invariant(new Set(teams).size === teams.length && new Set(policies.map(p => p.id)).size === policies.length, 'Duplicate allocation identity');
    invariant(Math.abs(sum(policies.map(p => p.share)) - 1) < 1e-9, 'Pool policies must sum to one');
    const shares: Record<string, number> = Object.create(null);
    for (const t of teams)
        shares[t] = 0;
    for (const a of awards)
        invariant(Object.hasOwn(shares, a.teamId) && policies.some(p => p.id === a.pool) && finiteNonnegative(a.points), 'Unknown award allocation');
    for (const p of policies) {
        invariant(finiteNonnegative(p.share), 'Invalid pool share');
        const rows = awards.filter(a => a.pool === p.id && (a.status === 'earned' || includeProvisional));
        const total = sum(rows.map(a => a.points));
        const denom = p.normalization.kind === 'fixed' ? p.normalization.denominator : total;
        if (p.normalization.kind === 'variable' && !complete)
            throw new Error('Variable actuals require explicit reporting policy');
        invariant(Number.isFinite(denom) && denom > 0, 'Invalid payout denominator');
        invariant(total <= denom + 1e-8 && (!complete || Math.abs(total - denom) < 1e-8), 'Point inventory mismatch');
        for (const a of rows)
            shares[a.teamId] = (shares[a.teamId] ?? 0) + p.share * a.points / denom;
    }
    return shares;
}
/** Round gross team payouts to cents with deterministic largest remainder. */
export function settleCents(potCents: number, shares: Readonly<Record<TeamId, number>>): Record<TeamId, number> {
    invariant(Number.isSafeInteger(potCents) && potCents >= 0 && Object.values(shares).every(finiteNonnegative) && Math.abs(sum(Object.values(shares)) - 1) < 1e-9, 'Invalid terminal allocation');
    const rows = Object.entries(shares).map(([team, share]) => { const x = potCents * share; return { team, cents: Math.floor(x), fraction: x - Math.floor(x) }; });
    let left = potCents - sum(rows.map(r => r.cents));
    invariant(left >= 0 && left <= rows.length, 'Rounding residual out of range');
    rows.sort((a, b) => b.fraction - a.fraction || (a.team < b.team ? -1 : a.team > b.team ? 1 : 0));
    for (let i = 0; i < left; i++)
        rows[i]!.cents++;
    return Object.fromEntries(rows.map(r => [r.team, r.cents]));
}
