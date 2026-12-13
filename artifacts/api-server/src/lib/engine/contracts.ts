/** New engine contracts; no dependency on legacy sports or persistence. */
export type TeamId = string;
export type Team = {
    id: TeamId;
    seed?: number;
    tags?: readonly string[];
};
export type ParticipantSource = {
    team: TeamId;
} | {
    winnerOf: string;
};
export type Slot = {
    id: string;
    stage: string;
    sides: readonly [
        ParticipantSource,
        ParticipantSource
    ];
    bestOf: number;
    neutral: boolean;
    kickoffAt?: string;
};
export type Game = {
    id: string;
    slotId: string;
    stage: string;
    number: number;
    a: TeamId;
    b: TeamId;
    winner: TeamId | null;
    scoreA?: number;
    scoreB?: number;
    metrics?: Readonly<Record<string, number>>;
};
export type Competition = {
    id: string;
    teams: readonly Team[];
    slots: readonly Slot[];
    byes: readonly {
        team: TeamId;
        stage: string;
    }[];
};
export type Outcome = {
    games: readonly Game[];
    complete: boolean;
    champion?: TeamId;
};
export type Path = {
    id: string;
    probability: number;
    outcome: Outcome;
};
export type WeightedPayout = {
    id: string;
    probability: number;
    outcome: Outcome;
    shares: Readonly<Record<TeamId, number>>;
};
export type Distribution = {
    kind: 'exact' | 'sampled' | 'hybrid';
    scenarios: readonly WeightedPayout[]; /** False when shares are conditional means, not full outcomes. */
    fullPayoutDistribution: boolean;
};
export const EPS = 1e-9;
export function invariant(ok: unknown, message: string): asserts ok { if (!ok)
    throw new Error(message); }
export function finiteNonnegative(x: number): boolean { return Number.isFinite(x) && x >= 0; }
export function sum(xs: Iterable<number>): number { let s = 0; for (const x of xs)
    s += x; return s; }
export function probability(x: number): number { invariant(finiteNonnegative(x) && x <= 1, 'Invalid probability'); return x; }
