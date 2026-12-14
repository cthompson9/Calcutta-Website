import model from "./model-2026.json";
import { espnTeams } from "./bindings";
import { CFP_2026 } from "./config";
import { requireThat } from "../../engine/db";
import type { Game } from "../../engine/contracts";
import type { Matchup } from "../../engine/bracket";
import type { MarketConstraint } from "../../engine/valuation";
import { matches } from "../../engine/predicates";
import type { GameLine, Quote } from "./markets";
export const modelEvidence = model;
export function forecast(lines: GameLine[], quotes: Quote[]) {
  requireThat(
    model.passed && model.records.length === model.trainGames,
    "UNVALIDATED_MODEL",
  );
  const ratings = new Map(
    Object.entries(espnTeams).map(([id, name]) => [
      name,
      (model.ratings as Record<string, number>)[id],
    ]),
  );
  const delta = (a: string, b: string, neutral: boolean) => {
    const left = ratings.get(a),
      right = ratings.get(b);
    requireThat(
      Number.isFinite(left) && Number.isFinite(right),
      "MISSING_RATING",
    );
    return left! - right! + (neutral ? 0 : 55);
  };
  const winModel = (m: Matchup) => {
    const line = lines.find((l) => l.slot === m.slot.id);
    if (line) {
      requireThat(
        [m.a, m.b].includes(line.home) && [m.a, m.b].includes(line.away),
        "MARKET_MATCHUP_CHANGED",
      );
      return line.home === m.a
        ? line.homeProbability
        : 1 - line.homeProbability;
    }
    return 1 / (1 + 10 ** (-delta(m.a, m.b, m.slot.neutral) / 400));
  };
  const scoreModel = (g: Game) => {
    const slot = CFP_2026.slots.find((s) => s.id === g.slotId)!;
    const d = delta(g.a, g.b, slot.neutral);
    const eligible = model.records.filter(
      (r) =>
        Math.abs(r.delta - d) <= 90 && (r.h > r.a ? g.a : g.b) === g.winner,
    );
    requireThat(eligible.length >= 5, "INSUFFICIENT_SCORE_SUPPORT");
    const groups = new Map<string, { a: number; b: number; weight: number }>();
    for (const row of eligible) {
      const key = row.h + "/" + row.a,
        cur = groups.get(key) ?? { a: row.h, b: row.a, weight: 0 };
      cur.weight++;
      groups.set(key, cur);
    }
    return [...groups.values()];
  };
  const constraints: MarketConstraint[] = quotes.map((q) => ({
    id: q.ticker,
    target: q.mark,
    lower: q.lower,
    upper: q.upper,
    reliability: q.kind === "champion" ? 4 : 8,
    predicate: (path) =>
      matches(
        CFP_2026,
        path.outcome,
        q.kind === "champion"
          ? { kind: "champion", team: q.team }
          : { kind: "game_winner", slotId: q.slot!, number: 1, team: q.team },
      ),
  }));
  return { winModel, scoreModel, markets: constraints };
}
