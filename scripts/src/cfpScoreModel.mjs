// Reproduce the frozen pre-playoff model with the public ESPN FBS scoreboard.
// Usage: node scripts/src/cfpScoreModel.mjs <cache directory> <output JSON>
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const [cache, output] = process.argv.slice(2);
if (!cache || !output) throw Error("Supply cache directory and output JSON");
await mkdir(cache, { recursive: true });
const base =
  "https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard";
const cutoff = "2026-12-07",
  holdoutStart = "2025-08-01";
const gates = {
  minimumHoldoutGames: 200,
  minimumOvertimeGames: 8,
  maximumWinnerBrier: 0.25,
  maximumMeanCalibrationError: 0.075,
  maximumTotalMae: 17,
  maximumMarginMae: 17,
  maximumOvertimeRateError: 0.04,
  minimumIntervalCoverage: 0.68,
  maximumIntervalCoverage: 0.92,
};
const games = new Map(),
  dates = [];
for (let y = 2023; y <= 2026; y++) {
  for (let t = Date.UTC(y, 7, 24); t <= Date.UTC(y, 11, 7); t += 86400000) {
    const d = new Date(t),
      day = d.toISOString().slice(0, 10);
    if (d.getUTCDay() === 6 && day <= cutoff)
      dates.push(day.replaceAll("-", ""));
  }
}
async function collect(date) {
  const file = join(cache, date + ".json"),
    uri = base + "?dates=" + date + "&groups=80&limit=100";
  let data;
  try {
    data = JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetch(uri, { signal: AbortSignal.timeout(25000) });
      if (res.ok) {
        data = await res.json();
        break;
      }
      if (attempt === 3)
        throw Error("Scoreboard " + res.status + " for " + date);
      await delay(600 * (attempt + 1));
    }
    await writeFile(file, JSON.stringify(data));
  }
  if (!Array.isArray(data.events)) throw Error("Invalid scoreboard " + date);
  for (const e of data.events) {
    const c = e.competitions?.[0],
      sides = c?.competitors ?? [],
      h = sides.find((x) => x.homeAway === "home"),
      a = sides.find((x) => x.homeAway === "away");
    if (
      !(c?.status?.type?.completed ?? e.status?.type?.completed) ||
      !h ||
      !a ||
      !/^\d+$/.test(h.score) ||
      !/^\d+$/.test(a.score)
    )
      continue;
    const hs = Number(h.score),
      as = Number(a.score);
    if (hs === as) continue;
    games.set(e.id, {
      id: e.id,
      date: e.date,
      season: e.season.year,
      home: h.team.id,
      away: a.team.id,
      h: hs,
      a: as,
      neutral: !!c.neutralSite,
      ot: (c.status?.period ?? e.status?.period ?? 4) > 4,
    });
  }
}
let cursor = 0;
await Promise.all(
  Array.from({ length: 3 }, async () => {
    while (cursor < dates.length) await collect(dates[cursor++]);
  }),
);
const ordered = [...games.values()].sort(
  (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
);
const ratings = new Map(),
  records = [],
  scored = [],
  get = (k) => ratings.get(k) ?? 1500;
let season;
function quantile(values, q) {
  return [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * q)];
}
for (const game of ordered) {
  if (season !== game.season) {
    for (const [k, v] of ratings) ratings.set(k, 1500 + (v - 1500) * 0.65);
    season = game.season;
  }
  const delta = get(game.home) - get(game.away) + (game.neutral ? 0 : 55),
    prob = 1 / (1 + 10 ** (-delta / 400));
  const homeWin = Number(game.h > game.a),
    total = game.h + game.a,
    margin = game.h - game.a;
  if (game.date >= holdoutStart && records.length >= 200) {
    const close = records.filter((r) => Math.abs(r.delta - delta) <= 90);
    if (close.length >= 20) {
      const totals = close.map((r) => r.h + r.a),
        margins = close.map((r) => r.h - r.a),
        mean = (x) => x.reduce((s, n) => s + n, 0) / x.length;
      scored.push({
        brier: (prob - homeWin) ** 2,
        bias: prob - homeWin,
        totalError: Math.abs(total - mean(totals)),
        marginError: Math.abs(margin - mean(margins)),
        overtime: game.ot,
        otError: mean(close.map((r) => Number(r.ot))) - Number(game.ot),
        covered:
          total >= quantile(totals, 0.1) && total <= quantile(totals, 0.9),
      });
    }
  }
  if (game.date < holdoutStart)
    records.push({
      delta: Math.round(delta),
      h: game.h,
      a: game.a,
      ot: game.ot,
    });
  const move = 25 * (homeWin - prob);
  ratings.set(game.home, get(game.home) + move);
  ratings.set(game.away, get(game.away) - move);
}
const avg = (k) => scored.reduce((s, r) => s + Number(r[k]), 0) / scored.length;
const metrics = {
  games: scored.length,
  overtimes: scored.filter((x) => x.overtime).length,
  winnerBrier: avg("brier"),
  meanCalibrationError: Math.abs(avg("bias")),
  totalMae: avg("totalError"),
  marginMae: avg("marginError"),
  overtimeRateError: Math.abs(avg("otError")),
  intervalCoverage: avg("covered"),
};
const passed =
  metrics.games >= gates.minimumHoldoutGames &&
  metrics.overtimes >= gates.minimumOvertimeGames &&
  metrics.winnerBrier < gates.maximumWinnerBrier &&
  metrics.meanCalibrationError <= gates.maximumMeanCalibrationError &&
  metrics.totalMae <= gates.maximumTotalMae &&
  metrics.marginMae <= gates.maximumMarginMae &&
  metrics.overtimeRateError <= gates.maximumOvertimeRateError &&
  metrics.intervalCoverage >= gates.minimumIntervalCoverage &&
  metrics.intervalCoverage <= gates.maximumIntervalCoverage;
const model = {
  version: "cfp-empirical-elo-1",
  source: base,
  groups: 80,
  sample: "Saturday FBS scoreboards",
  dates,
  cutoff,
  holdoutStart,
  inputSha256: createHash("sha256")
    .update(JSON.stringify(ordered))
    .digest("hex"),
  trainGames: records.length,
  metrics,
  gates,
  passed,
  ratings: Object.fromEntries(ratings),
  records,
};
await writeFile(output, JSON.stringify(model) + "\n");
console.log(
  JSON.stringify({ trainGames: records.length, metrics, gates, passed }),
);
if (!passed) process.exitCode = 2;
