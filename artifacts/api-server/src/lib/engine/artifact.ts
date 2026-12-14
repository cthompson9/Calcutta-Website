import { gzipSync, gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { requireThat } from "./db";
import { validateDistribution } from "./valuation";
import type { Distribution, Game } from "./contracts";
type Packed = { version: 1; hash: string; payload: string; bytes: number };
export function packDistribution(d: Distribution, teams: string[]): Packed {
  validateDistribution(d, teams);
  requireThat(d.scenarios.length <= 32768, "ARTIFACT_TOO_LARGE");
  const games: Game[] = [],
    lookup = new Map<string, number>();
  const scenarios = d.scenarios.map((s) => [
    s.id,
    s.probability,
    s.outcome.champion,
    s.outcome.games.map((g) => {
      const key = JSON.stringify(g),
        known = lookup.get(key);
      if (known !== undefined) return known;
      lookup.set(key, games.length);
      games.push(g);
      return games.length - 1;
    }),
    teams.map((team) => s.shares[team]),
  ]);
  const bytes = Buffer.from(
    JSON.stringify({
      teams,
      games,
      scenarios,
      kind: d.kind,
      full: d.fullPayoutDistribution,
    }),
  );
  requireThat(bytes.length <= 32 * 1024 * 1024, "ARTIFACT_TOO_LARGE");
  return {
    version: 1,
    hash: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
    payload: gzipSync(bytes).toString("base64"),
  };
}
const cache = new Map<string, Distribution>();
export function unpackDistribution(
  p: Packed,
  pool: number,
  snapshot: number,
  teams: string[],
): Distribution {
  requireThat(
    p.version === 1 &&
      p.bytes > 0 &&
      p.bytes <= 32 * 1024 * 1024 &&
      p.payload.length <= 32 * 1024 * 1024,
    "INVALID_ARTIFACT",
  );
  const key = pool + "/" + snapshot + "/" + p.hash,
    prior = cache.get(key);
  if (prior) return prior;
  const bytes = gunzipSync(Buffer.from(p.payload, "base64"), {
    maxOutputLength: p.bytes,
  });
  requireThat(
    bytes.length === p.bytes &&
      createHash("sha256").update(bytes).digest("hex") === p.hash,
    "INVALID_ARTIFACT",
  );
  const value = JSON.parse(bytes.toString("utf8"));
  requireThat(
    JSON.stringify(value.teams) === JSON.stringify(teams) &&
      value.scenarios.length <= 32768,
    "INVALID_ARTIFACT",
  );
  const distribution: Distribution = {
    kind: value.kind,
    fullPayoutDistribution: value.full,
    scenarios: value.scenarios.map(
      ([id, probability, champion, refs, shares]: [
        string,
        number,
        string,
        number[],
        number[],
      ]) => ({
        id,
        probability,
        shares: Object.fromEntries(teams.map((t, i) => [t, shares[i]])),
        outcome: {
          complete: true,
          champion,
          games: refs.map((i) => value.games[i]),
        },
      }),
    ),
  };
  validateDistribution(distribution, teams);
  if (cache.size >= 2) cache.delete(cache.keys().next().value!);
  cache.set(key, distribution);
  return distribution;
}
export type DistributionArtifact = Packed;
