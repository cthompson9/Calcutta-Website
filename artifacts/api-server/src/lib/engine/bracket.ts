import { invariant, probability, type Competition, type Game, type Slot, type TeamId, type Path, type ParticipantSource } from './contracts';
export type Matchup = {
    slot: Slot;
    a: TeamId;
    b: TeamId;
    number: number;
    priorGames: readonly Game[];
};
export type WinModel = (match: Matchup) => number;
export type Replay = {
    games: Game[];
    winners: Map<string, TeamId>;
    complete: boolean;
    champion?: TeamId;
};
export function validateCompetition(c: Competition) {
    const ids = new Set(c.teams.map(t => t.id));
    invariant(ids.size === c.teams.length && ids.size >= 2, 'Invalid entrants');
    const seen = new Set<string>(), sources = new Set<string>();
    for (const s of c.slots) {
        invariant(!seen.has(s.id) && !!s.id && Number.isSafeInteger(s.bestOf) && s.bestOf >= 1 && s.bestOf % 2 === 1, 'Invalid slot');
        for (const p of s.sides) {
            const key = 'team' in p ? 't:' + p.team : 's:' + p.winnerOf;
            invariant('team' in p ? ids.has(p.team) : seen.has(p.winnerOf), 'Unresolved source');
            invariant(!sources.has(key), 'Source used twice');
            sources.add(key);
        }
        seen.add(s.id);
    }
    invariant(c.slots.length === ids.size - 1, 'Single elimination requires entrants minus one slots');
    invariant([...ids].every(t => sources.has('t:' + t)), 'Missing entrant');
    invariant(c.slots.slice(0, -1).every(s => sources.has('s:' + s.id)), 'Disconnected bracket');
    const byeKeys = new Set<string>();
    for (const b of c.byes) {
        const k = b.team + '\0' + b.stage;
        invariant(ids.has(b.team) && !byeKeys.has(k), 'Invalid bye');
        byeKeys.add(k);
    }
}
function source(p: ParticipantSource, w: Map<string, TeamId>): TeamId | undefined { return 'team' in p ? p.team : w.get(p.winnerOf); }
function validateGame(g: Game, s: Slot, a: TeamId, b: TeamId, n: number) {
    invariant(g.slotId === s.id && g.stage === s.stage && g.number === n && g.a === a && g.b === b, 'Game does not match slot');
    invariant(g.winner === a || g.winner === b, 'Knockout final must have winner');
    if (g.scoreA !== undefined || g.scoreB !== undefined) {
        invariant(Number.isSafeInteger(g.scoreA) && Number.isSafeInteger(g.scoreB) && g.scoreA! >= 0 && g.scoreB! >= 0 && g.scoreA !== g.scoreB, 'Invalid knockout scores');
        invariant(g.winner === (g.scoreA! > g.scoreB! ? a : b), 'Score/winner mismatch');
    }
}
/** Canonical finals must be unique, contiguous, and compatible with prior advancement. */
export function replay(c: Competition, finals: readonly Game[]): Replay {
    validateCompetition(c);
    const grouped = new Map<string, Game[]>(), ids = new Set<string>();
    for (const g of finals) {
        invariant(!ids.has(g.id), 'Duplicate event id');
        ids.add(g.id);
        const list = grouped.get(g.slotId) ?? [];
        list.push(g);
        grouped.set(g.slotId, list);
    }
    const winners = new Map<string, TeamId>(), games: Game[] = [];
    for (const s of c.slots) {
        const list = (grouped.get(s.id) ?? []).sort((x, y) => x.number - y.number);
        grouped.delete(s.id);
        const a = source(s.sides[0], winners), b = source(s.sides[1], winners);
        if (!a || !b) {
            invariant(!list.length, 'Final has unresolved participants');
            continue;
        }
        const wins = new Map([[a, 0], [b, 0]]);
        const need = (s.bestOf + 1) / 2;
        for (let i = 0; i < list.length; i++) {
            const g = list[i]!;
            invariant(!winners.has(s.id), 'Game after clinch');
            validateGame(g, s, a, b, i + 1);
            games.push(g);
            const v = (wins.get(g.winner!) ?? 0) + 1;
            wins.set(g.winner!, v);
            if (v === need)
                winners.set(s.id, g.winner!);
        }
    }
    invariant(!grouped.size, 'Unknown slot');
    const champion = winners.get(c.slots[c.slots.length - 1]!.id);
    return { games, winners, complete: winners.size === c.slots.length, champion };
}
/** Exact fixed-tree enumeration; best-of-N supported, guard against exponential growth. */
export function enumerate(c: Competition, finals: readonly Game[], model: WinModel, maxPaths = 100000): Path[] {
    const actual = replay(c, finals);
    invariant(Number.isSafeInteger(maxPaths) && maxPaths > 0, 'Invalid path cap');
    const paths: Path[] = [];
    const known = new Map(actual.games.map(g => [`${g.slotId}:${g.number}`, g]));
    function slotAt(i: number, w: Map<string, TeamId>, games: Game[], p: number) {
        if (i === c.slots.length) {
            invariant(paths.length < maxPaths, 'Exact path cap exceeded; select a sampled generator');
            paths.push({ id: String(paths.length), probability: p, outcome: { games: [...games], complete: true, champion: w.get(c.slots[i - 1]!.id) } });
            return;
        }
        const slot = c.slots[i]!, a = source(slot.sides[0], w)!, b = source(slot.sides[1], w)!, need = (slot.bestOf + 1) / 2;
        function gameAt(n: number, wa: number, wb: number, q: number) {
            if (wa === need || wb === need) {
                const next = new Map(w);
                next.set(slot.id, wa === need ? a : b);
                slotAt(i + 1, next, games, q);
                return;
            }
            const final = known.get(`${slot.id}:${n}`);
            if (final) {
                validateGame(final, slot, a, b, n);
                games.push(final);
                gameAt(n + 1, wa + Number(final.winner === a), wb + Number(final.winner === b), q);
                games.pop();
                return;
            }
            const prob = probability(model({ slot, a, b, number: n, priorGames: games }));
            for (const [winner, weight] of [[a, prob], [b, 1 - prob]] as const) {
                if (weight === 0)
                    continue;
                games.push({ id: `${slot.id}:${n}`, slotId: slot.id, stage: slot.stage, number: n, a, b, winner });
                gameAt(n + 1, wa + Number(winner === a), wb + Number(winner === b), q * weight);
                games.pop();
            }
        }
        gameAt(1, 0, 0, p);
    }
    slotAt(0, new Map(), [], 1);
    return paths;
}
