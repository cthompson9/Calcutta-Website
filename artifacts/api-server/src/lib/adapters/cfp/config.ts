import type { Competition, Slot, ParticipantSource } from '../../engine/contracts';
import type { Rule, PoolPolicy } from '../../engine/scoring';
export const CFP_SOURCE = 'https://collegefootballplayoff.com/sports/2024/12/2/bracket';
export const CFP_FIELD = [
    ['Georgia', 'SEC', true], ['Utah', 'Big 12', true], ['Notre Dame', 'Independent', false], ['Wake Forest', 'ACC', true], ['Texas', 'SEC', false], ['Tennessee', 'SEC', false], ['Miami', 'ACC', false], ['BYU', 'Big 12', false], ['Indiana', 'Big Ten', true], ['Texas Tech', 'Big 12', false], ['Iowa', 'Big Ten', false], ['Boise State', 'Pac-12', true],
] as const;
const t = (seed: number): ParticipantSource => ({ team: CFP_FIELD[seed - 1]![0] });
const w = (winnerOf: string): ParticipantSource => ({ winnerOf });
const slot = (id: string, stage: string, a: ParticipantSource, b: ParticipantSource, date: string, neutral = true): Slot => ({ id, stage, sides: [a, b], bestOf: 1, neutral, kickoffAt: date });
export const CFP_2026: Competition = { id: 'CFP_POSTSEASON:2026', teams: CFP_FIELD.map(([id, , champ], i) => ({ id, seed: i + 1, tags: champ ? ['conference_champion'] : [] })), byes: CFP_FIELD.slice(0, 4).map(([team]) => ({ team, stage: 'quarterfinal' })), slots: [
        slot('r1-89', 'first_round', t(8), t(9), '2026-12-18T20:00:00-05:00', false), slot('r1-512', 'first_round', t(5), t(12), '2026-12-19T15:30:00-05:00', false), slot('r1-611', 'first_round', t(6), t(11), '2026-12-19T12:00:00-05:00', false), slot('r1-710', 'first_round', t(7), t(10), '2026-12-19T19:30:00-05:00', false),
        slot('qf-1', 'quarterfinal', t(1), w('r1-89'), '2027-01-01T16:00:00-05:00'), slot('qf-4', 'quarterfinal', t(4), w('r1-512'), '2027-01-01T20:00:00-05:00'), slot('qf-3', 'quarterfinal', t(3), w('r1-611'), '2027-01-01T12:00:00-05:00'), slot('qf-2', 'quarterfinal', t(2), w('r1-710'), '2026-12-30T19:30:00-05:00'),
        slot('sf-1', 'semifinal', w('qf-1'), w('qf-4'), '2027-01-14T19:30:00-05:00'), slot('sf-2', 'semifinal', w('qf-3'), w('qf-2'), '2027-01-15T19:30:00-05:00'), slot('final', 'championship', w('sf-1'), w('sf-2'), '2027-01-25T19:30:00-05:00'),
    ] };
/** Initial seed values only; production must load authoritative calcutta_rules. */
export const CFP_DEFAULT_RULES: readonly Rule[] = [{ id: 'qf_bye', kind: 'bye', stage: 'quarterfinal', points: 2.5 }, { id: 'qf_advance', kind: 'advancement', stage: 'first_round', points: 2.5 }, { id: 'sf_advance', kind: 'advancement', stage: 'quarterfinal', points: 5 }, { id: 'final_advance', kind: 'advancement', stage: 'semifinal', points: 12.5 }, { id: 'champion', kind: 'advancement', stage: 'championship', points: 25 }, { id: 'champ_bounty', kind: 'opponent_bounty', tag: 'conference_champion', selfIfChampion: true, points: 1 }, { id: 'elite_d', kind: 'ranked_metric', metric: 'points_allowed', count: 5, direction: 'asc', points: 1 }];
export const CFP_POOL_POLICY: readonly PoolPolicy[] = [{ id: 'main', share: 1, normalization: { kind: 'fixed', denominator: 100 } }];
