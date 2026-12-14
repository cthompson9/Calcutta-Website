import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { rows, requireThat, type Tx } from "../../engine/db";
import { CFP_2026 } from "./config";
import { espnSlots, espnTeams } from "./bindings";
import { ingestScoreboard } from "./provider";
import { fetchScoreboards } from "./markets";
import type { Game } from "../../engine/contracts";
export async function storeActuals(
  tx: Tx,
  poolId: number,
  feed: Awaited<ReturnType<typeof fetchScoreboards>>,
) {
  const [scope] = await rows<{ season_id: number }>(
    tx,
    sql`select c.season_id from calcuttas c join agent_competitions a on a.pool_id=c.id
    where c.id=${poolId} and a.adapter=${CFP_2026.id} and c.competition_format='CFP_POSTSEASON' for update of a`,
  );
  requireThat(scope, "FORBIDDEN", 403);
  const bindings = await rows<{ slotId: string; providerEventId: string }>(
    tx,
    sql`select slot_key as "slotId",provider_event_id as "providerEventId" from agent_game_bindings where pool_id=${poolId}`,
  );
  requireThat(
    bindings.length === 11 &&
      bindings.every((b) => espnSlots[b.slotId] === b.providerEventId),
    "INVALID_BINDINGS",
  );
  const previous = await rows<{ game: Game }>(
    tx,
    sql`select e.source_data->'engineGame' as game from agent_game_bindings b join events e on e.id=b.event_id
    where b.pool_id=${poolId} and e.status='final' and e.source_data->>'engineGame' is not null`,
  );
  const parsed = ingestScoreboard(
    { events: feed.map((r) => r.event) },
    bindings,
    espnTeams,
    previous.map((p) => p.game),
  );
  requireThat(parsed.requiresReview.length === 0, "FINAL_CORRECTION_REVIEW");
  const teams = await rows<{
    team_id: number;
    team: string;
    participant_id: number;
  }>(
    tx,
    sql`select e.team_id,e.metadata->>'engineTeam' as team,p.id as participant_id
    from calcutta_entries e join calcutta_calendars c on c.calcutta_id=e.calcutta_id join calendar_participants p on p.calendar_id=c.id and p.team_id=e.team_id where e.calcutta_id=${poolId}`,
  );
  const now = new Date().toISOString();
  for (const item of parsed.evidence) {
    const source = feed.find((r) => r.slot === item.slotId)!,
      raw = source.event,
      comp = (raw.competitions as any[])[0],
      sides = comp.competitors;
    const h = sides.find((x: any) => x.homeAway === "home"),
      a = sides.find((x: any) => x.homeAway === "away");
    requireThat(h && a, "INVALID_PROVIDER_SIDES");
    const ht = teams.find((t) => t.team === espnTeams[h.team.id]),
      at = teams.find((t) => t.team === espnTeams[a.team.id]);
    const slot = CFP_2026.slots.find((s) => s.id === item.slotId)!;
    const known = new Set([ht?.team, at?.team]);
    for (const side of slot.sides)
      if ("team" in side)
        requireThat(known.has(side.team), "PROVIDER_MATCHUP_CHANGED");
    if (!ht || !at) {
      requireThat(item.status !== "final", "UNKNOWN_PROVIDER_TEAM");
      continue;
    }
    const date = raw.date;
    requireThat(
      typeof date === "string" && Number.isFinite(Date.parse(date)),
      "INVALID_KICKOFF",
    );
    const week =
      ["first_round", "quarterfinal", "semifinal", "championship"].indexOf(
        slot.stage,
      ) + 1;
    const [event] = await rows<{ id: number }>(
      tx,
      sql`insert into events(season_id,sport,competition,source,source_event_id,week,event_date,kickoff_at,away_team_id,home_team_id,status,away_score,home_score,source_data)
      values(${scope.season_id},'CFB','CFP_POSTSEASON','espn',${item.providerEventId},${week},(${date}::timestamptz at time zone 'America/New_York')::date,${date},${at.team_id},${ht.team_id},${item.status},
      ${item.game ? Number(a.score) : null},${item.game ? Number(h.score) : null},${JSON.stringify({ sourceUrl: source.url, fetchedAt: now, raw, engineGame: item.game ?? null })}::jsonb)
      on conflict(season_id,sport,competition,source,source_event_id) do update set week=excluded.week,event_date=excluded.event_date,kickoff_at=excluded.kickoff_at,
      home_team_id=excluded.home_team_id,away_team_id=excluded.away_team_id,status=excluded.status,away_score=excluded.away_score,home_score=excluded.home_score,source_data=excluded.source_data,updated_at=now() returning id`,
    );
    await tx.execute(
      sql`update agent_game_bindings set event_id=${event!.id} where pool_id=${poolId} and slot_key=${item.slotId}`,
    );
    await tx.execute(
      sql`update calendar_games set home_participant_id=${ht.participant_id},away_participant_id=${at.participant_id} where id=(select calendar_game_id from agent_game_bindings where pool_id=${poolId} and slot_key=${item.slotId})`,
    );
  }
  const cache = feed.map((x) => ({
    slot: x.slot,
    id: x.event.id,
    sourceUrl: x.url,
    date: x.event.date,
    raw: x.event,
  }));
  await tx.execute(sql`insert into refresh_job_states(season_id,sport,competition,job,schedule_cache,schedule_fetched_at,last_succeeded_at,last_attempted_at,last_result)
    values(${scope.season_id},'CFB','CFP_POSTSEASON',${"cfp:" + poolId},${JSON.stringify(cache)}::jsonb,now(),now(),now(),${JSON.stringify({ missing: parsed.missingProviderIds, finals: parsed.finals.length })}::jsonb)
    on conflict(season_id,sport,competition,job) do update set schedule_cache=excluded.schedule_cache,schedule_fetched_at=now(),last_succeeded_at=now(),last_attempted_at=now(),last_error=null,last_result=excluded.last_result`);
  return parsed;
}
