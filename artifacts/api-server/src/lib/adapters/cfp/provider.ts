import { invariant, type Game } from '../../engine/contracts';
import { replay } from '../../engine/bracket';
import { CFP_2026 } from './config';
export const ESPN_CFB_SCOREBOARD = 'https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard';
export type EventBinding = {
    slotId: string;
    providerEventId: string;
};
export type ProviderIdentity = Readonly<Record<string, string>>; // verified ESPN team ID -> engine team ID
export type SourceEvent = {
    id?: string;
    date?: string;
    season?: {
        year?: number;
        type?: number;
    };
    status?: {
        type?: {
            state?: string;
            completed?: boolean;
            name?: string;
        };
    };
    competitions?: {
        date?: string;
        status?: SourceEvent['status'];
        competitors?: {
            team?: {
                id?: string;
            };
            score?: string | number;
            homeAway?: string;
        }[];
    }[];
};
export type Evidence = {
    slotId: string;
    providerEventId: string;
    status: 'scheduled' | 'in_progress' | 'final' | 'unavailable';
    raw: SourceEvent;
    game?: Game;
};
const intScore = (v: unknown) => { invariant((typeof v === 'string' && /^\d+$/.test(v)) || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0), 'Malformed provider score'); const n = Number(v); invariant(Number.isSafeInteger(n) && n >= 0, 'Invalid provider score'); return n; };
/** Provider IDs must be confirmed outside the parser. Non-CFP bowls are ignored.
 * A missing event is not a deletion. Caller retains prior evidence and exposes missing IDs.
 * Explicit non-final corrections require reconciliation/review, not silent deletion. */
export function ingestScoreboard(payload: {
    events?: SourceEvent[];
}, bindings: readonly EventBinding[], identities: ProviderIdentity, previous: readonly Game[] = []) {
    invariant(Array.isArray(payload.events), 'Malformed scoreboard');
    const byId = new Map(bindings.map(b => [b.providerEventId, b.slotId]));
    const bySlot = new Set(bindings.map(b => b.slotId));
    invariant(byId.size === bindings.length && bySlot.size === bindings.length && bindings.every(b => !!b.providerEventId && CFP_2026.slots.some(s => s.id === b.slotId)), 'Invalid event bindings');
    const previousBySlot = new Map(previous.map(g => [g.slotId, g]));
    replay(CFP_2026, previous);
    const selected = new Map<string, SourceEvent>();
    for (const event of payload.events) {
        if (event.id && byId.has(event.id)) {
            invariant(!selected.has(event.id), 'Duplicate provider event');
            selected.set(event.id, event);
        }
    }
    const evidence: Evidence[] = [], missing: string[] = [];
    const next: Game[] = [];
    const changedFromFinal: string[] = [];
    const winners = new Map<string, string>();
    // Topological order ensures actual winners, not guessed participants, select slots.
    for (const slot of CFP_2026.slots) {
        const binding = bindings.find(b => b.slotId === slot.id);
        const e = binding ? selected.get(binding.providerEventId) : undefined;
        const prior = previousBySlot.get(slot.id);
        if (!e) {
            if (binding)
                missing.push(binding.providerEventId);
            if (prior) {
                next.push(prior);
                winners.set(slot.id, prior.winner!);
            }
            continue;
        }
        invariant(e.season?.year === 2026 && e.season.type === 3, 'Wrong CFP source season/type');
        invariant(e.competitions?.length === 1, 'Ambiguous provider competition');
        const comp = e.competitions[0]!;
        const type = comp.status?.type ?? e.status?.type;
        const row: Evidence = { slotId: slot.id, providerEventId: binding!.providerEventId, status: 'unavailable', raw: e };
        if (type?.completed === true && type.state === 'post' && /^STATUS_FINAL(?:_|$)/.test(type.name ?? '')) {
            const sides = slot.sides.map(s => 'team' in s ? s.team : winners.get(s.winnerOf));
            invariant(sides[0] && sides[1], 'Final has unknown bracket participants');
            const competitors = comp.competitors ?? [];
            invariant(competitors.length === 2, 'Invalid provider competitors');
            const resolved = competitors.map(x => ({ team: x.team?.id ? identities[x.team.id] : undefined, score: intScore(x.score) }));
            const a = resolved.find(x => x.team === sides[0]), b = resolved.find(x => x.team === sides[1]);
            invariant(a && b && a.team !== b.team && a.score !== b.score, 'Provider matchup/score mismatch');
            const game: Game = { id: binding!.providerEventId, slotId: slot.id, stage: slot.stage, number: 1, a: sides[0], b: sides[1], winner: a.score > b.score ? sides[0] : sides[1], scoreA: a.score, scoreB: b.score };
            row.game = game;
            row.status = 'final';
            next.push(game);
            winners.set(slot.id, game.winner!);
        }
        else {
            row.status = type?.state === 'in' ? 'in_progress' : type?.state === 'pre' ? 'scheduled' : 'unavailable';
            if (prior) {
                changedFromFinal.push(slot.id);
                next.push(prior);
                winners.set(slot.id, prior.winner!);
            }
        }
        evidence.push(row);
    }
    // If an upstream correction invalidates a downstream result, reject whole batch.
    replay(CFP_2026, next);
    return { finals: next, evidence, missingProviderIds: missing, requiresReview: changedFromFinal };
}
/** Known schedule only; no background provider activity in this library. */
export function dueSlots(now: Date, finals: readonly Game[], options: {
    completionDelayMs?: number;
    includeFinals?: boolean;
} = {}): string[] {
    const ms = now.getTime(), delay = options.completionDelayMs ?? 3.5 * 3600000;
    invariant(Number.isFinite(ms) && Number.isFinite(delay) && delay >= 0, 'Invalid scheduler input');
    const settled = new Set(finals.map(g => g.slotId));
    return CFP_2026.slots.filter(s => Date.parse(s.kickoffAt!) + delay <= ms && (!settled.has(s.id) || options.includeFinals)).map(s => s.id);
}
