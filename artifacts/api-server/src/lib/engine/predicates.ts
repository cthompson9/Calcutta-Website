import { invariant, type Competition, type Outcome, type TeamId } from './contracts';
/** Serializable, auditable predicate vocabulary. Extend with standings/qualification
 * predicates when the league generator can supply verified stage entrants. */
export type OutcomePredicate = {
    kind: 'champion';
    team: TeamId;
} | {
    kind: 'stage_participant';
    team: TeamId;
    stage: string;
} | {
    kind: 'game_winner' | 'game_loser';
    team: TeamId;
    slotId: string;
    number: number;
    opponent?: TeamId;
} | {
    kind: 'game_matchup';
    slotId: string;
    number: number;
    teams: readonly [
        TeamId,
        TeamId
    ];
} | {
    kind: 'win_count';
    team: TeamId;
    stage?: string;
    atLeast: number;
} | {
    kind: 'series_length';
    slotId: string;
    atLeast: number;
} | {
    kind: 'and' | 'or';
    clauses: readonly OutcomePredicate[];
} | {
    kind: 'not';
    clause: OutcomePredicate;
};
export function matches(c: Competition, o: Outcome, p: OutcomePredicate): boolean {
    switch (p.kind) {
        case 'champion': return o.champion === p.team;
        case 'stage_participant': return c.byes.some(b => b.team === p.team && b.stage === p.stage) || o.games.some(g => g.stage === p.stage && (g.a === p.team || g.b === p.team));
        case 'game_winner': return o.games.some(g => g.slotId === p.slotId && g.number === p.number && g.winner === p.team && (!p.opponent || (g.a === p.opponent || g.b === p.opponent) && p.opponent !== p.team));
        case 'game_loser': return o.games.some(g => g.slotId === p.slotId && g.number === p.number && (g.a === p.team || g.b === p.team) && g.winner !== null && g.winner !== p.team && (!p.opponent || g.winner === p.opponent));
        case 'game_matchup': return o.games.some(g => g.slotId === p.slotId && g.number === p.number && ((g.a === p.teams[0] && g.b === p.teams[1]) || (g.a === p.teams[1] && g.b === p.teams[0])));
        case 'win_count':
            invariant(Number.isSafeInteger(p.atLeast) && p.atLeast >= 0, 'Invalid win threshold');
            return o.games.filter(g => g.winner === p.team && (!p.stage || g.stage === p.stage)).length >= p.atLeast;
        case 'series_length':
            invariant(Number.isSafeInteger(p.atLeast) && p.atLeast > 0, 'Invalid series threshold');
            return o.games.filter(g => g.slotId === p.slotId).length >= p.atLeast;
        case 'and':
            invariant(p.clauses.length > 0, 'Empty conjunction');
            return p.clauses.every(v => matches(c, o, v));
        case 'or':
            invariant(p.clauses.length > 0, 'Empty disjunction');
            return p.clauses.some(v => matches(c, o, v));
        case 'not': return !matches(c, o, p.clause);
    }
}
