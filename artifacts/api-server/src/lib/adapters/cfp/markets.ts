import { isDeepStrictEqual } from "node:util";
import { z } from "zod/v4";
import { CFP_2026 } from "./config";
import {
  espnSlots,
  espnTeams,
  scoreboardDates,
  scoreboardUrl,
} from "./bindings";
import { requireThat } from "../../engine/db";
import type { SourceEvent } from "./provider";
export const titleUrl =
  "https://api.elections.kalshi.com/trade-api/v2/markets?event_ticker=KXNCAAF-27&limit=200";
const titles: Record<string, [string, string]> = {
  UGA: ["Georgia", "Georgia"],
  UTAH: ["Utah", "Utah"],
  ND: ["Notre Dame", "Notre Dame"],
  WAKE: ["Wake Forest", "Wake Forest"],
  TEX: ["Texas", "Texas"],
  TENN: ["Tennessee", "Tennessee"],
  MIA: ["Miami", "Miami (FL)"],
  BYU: ["BYU", "BYU"],
  IND: ["Indiana", "Indiana"],
  TTU: ["Texas Tech", "Texas Tech"],
  IOWA: ["Iowa", "Iowa"],
  BSU: ["Boise State", "Boise St."],
};
export type Quote = {
  source: string;
  sourceUrl: string;
  ticker: string;
  team: string;
  slot: string | null;
  kind: "champion" | "moneyline";
  lower: number;
  upper: number;
  mark: number;
  raw: Record<string, unknown>;
};
export type GameLine = {
  slot: string;
  home: string;
  away: string;
  homeProbability: number;
  homeMargin: number;
  total: number;
};
async function boundedJson(url: string, fetcher: typeof fetch) {
  const response = await fetcher(url, {
    signal: AbortSignal.timeout(15000),
    redirect: "error",
  });
  if (!response.ok || !response.body) throw Error("PROVIDER_UNAVAILABLE");
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let bytes = 0,
    text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      requireThat(bytes <= 6_000_000, "PROVIDER_RESPONSE_TOO_LARGE");
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
  }
}
export async function fetchScoreboards(fetcher: typeof fetch = fetch) {
  const byId = new Map(
    Object.entries(espnSlots).map(([slot, provider]) => [provider, slot]),
  );
  const selected: {
    event: SourceEvent & Record<string, any>;
    url: string;
    slot: string;
  }[] = [];
  for (const date of scoreboardDates) {
    const url = scoreboardUrl(date),
      record = await boundedJson(url, fetcher);
    requireThat(Array.isArray(record.events), "INVALID_PROVIDER_PAYLOAD");
    const pageSlots = new Set<string>();
    for (const e of record.events) {
      const slot = byId.get(e.id);
      if (!slot) continue;
      requireThat(!pageSlots.has(slot), "INCORRECT_PROVIDER_BINDING");
      pageSlots.add(slot);
      requireThat(
        e.season?.year === 2026 &&
          e.season?.type === 3 &&
          Array.isArray(e.competitions) &&
          e.competitions.length === 1,
        "INCORRECT_PROVIDER_BINDING",
      );
      const label =
        e.competitions[0]?.notes
          ?.map((n: { headline?: string }) => n.headline ?? "")
          .join(" ") ?? "";
      requireThat(
        /College Football Playoff/i.test(label),
        "INCORRECT_PROVIDER_BINDING",
      );
      const prior = selected.find((s) => s.slot === slot);
      if (prior) {
        requireThat(
          prior.url !== url && isDeepStrictEqual(prior.event, e),
          "CONFLICTING_PROVIDER_EVENT",
        );
        continue;
      }
      selected.push({ event: e, slot, url });
    }
  }
  return selected;
}
const labelPrice = z
  .string()
  .regex(/^\d+(\.\d+)?$/)
  .transform(Number)
  .pipe(z.number().min(0).max(1));
const us = (s: unknown) => {
  requireThat(
    typeof s === "string" && /^[+-]?\d+$/.test(s) && Math.abs(Number(s)) >= 100,
    "INVALID_MONEYLINE",
  );
  const n = Number(s);
  return n > 0 ? 100 / (n + 100) : -n / (-n + 100);
};
export async function fetchMarketEvidence(
  feed: Awaited<ReturnType<typeof fetchScoreboards>>,
  finals: readonly string[],
  fetcher: typeof fetch = fetch,
) {
  const fetchedAt = new Date().toISOString(),
    quotes: Quote[] = [],
    lines: GameLine[] = [];
  const body = await boundedJson(titleUrl, fetcher);
  requireThat(
    Array.isArray(body.markets) && !body.cursor,
    "INCOMPLETE_FUTURES",
  );
  for (const [code, [team, display]] of Object.entries(titles)) {
    const ticker = "KXNCAAF-27-" + code,
      matches = body.markets.filter(
        (m: { ticker: string }) => m.ticker === ticker,
      );
    requireThat(matches.length === 1, "INCOMPLETE_FUTURES");
    const m = matches[0];
    requireThat(
      m.event_ticker === "KXNCAAF-27" &&
        m.market_type === "binary" &&
        m.yes_sub_title === display &&
        typeof m.rules_primary === "string" &&
        m.rules_primary
          .toLowerCase()
          .includes(
            "wins the college football playoff national championship game",
          ),
      "INVALID_SETTLEMENT_TERMS",
    );
    if (m.status !== "active") {
      requireThat(
        (m.status === "finalized" || m.status === "determined") &&
          (m.result === "no" || m.result === "yes"),
        "MARKET_UNAVAILABLE",
      );
      continue;
    }
    const lower = labelPrice.parse(m.yes_bid_dollars),
      upper = labelPrice.parse(m.yes_ask_dollars);
    requireThat(
      upper > 0 && upper >= lower && upper - lower <= 0.15,
      "UNUSABLE_FUTURES",
    );
    quotes.push({
      source: "kalshi",
      sourceUrl: titleUrl,
      ticker,
      team,
      slot: null,
      kind: "champion",
      lower,
      upper,
      mark: (lower + upper) / 2,
      raw: m,
    });
  }
  for (const { slot, event, url } of feed) {
    if (finals.includes(slot)) continue;
    const comp = (event.competitions as any[])[0],
      home = comp.competitors.find((x: any) => x.homeAway === "home")?.team?.id,
      away = comp.competitors.find((x: any) => x.homeAway === "away")?.team?.id;
    if (!espnTeams[home] || !espnTeams[away]) continue;
    const odds = comp.odds?.find((o: any) => o.provider?.name === "DraftKings");
    requireThat(odds, "MISSING_GAME_MARKET");
    const h = us(odds.moneyline?.home?.close?.odds),
      a = us(odds.moneyline?.away?.close?.odds);
    const line = odds.pointSpread?.home?.close?.line,
      total = odds.overUnder;
    requireThat(
      line != null &&
        Number.isFinite(Number(line)) &&
        Number.isFinite(total) &&
        total > 0,
      "MISSING_SPREAD_TOTAL",
    );
    const fair = h / (h + a),
      ht = espnTeams[home]!,
      at = espnTeams[away]!;
    lines.push({
      slot,
      home: ht,
      away: at,
      homeProbability: fair,
      homeMargin: -Number(line),
      total,
    });
    quotes.push({
      source: "espn_draftkings",
      sourceUrl: url,
      ticker: "espn:" + event.id + ":home",
      team: ht,
      slot,
      kind: "moneyline",
      lower: fair,
      upper: fair,
      mark: fair,
      raw: {
        eventId: event.id,
        home,
        away,
        homeOdds: odds.moneyline.home.close.odds,
        awayOdds: odds.moneyline.away.close.odds,
        homeSpread: Number(line),
        total,
      },
    });
  }
  requireThat(feed.length === CFP_2026.slots.length, "INCOMPLETE_SCHEDULE");
  return { fetchedAt, quotes, lines };
}
