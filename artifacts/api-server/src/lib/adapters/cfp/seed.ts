import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { CFP_2026, CFP_DEFAULT_RULES, CFP_FIELD } from "./config";
import { espnSlots, espnTeams } from "./bindings";
import { requireThat, rows, type Tx } from "../../engine/db";
import { parseCfpRules } from "./service";
import { project } from "../../engine/agent/projection";
import { recordRevision } from "../../engine/agent/history";

async function id(tx: Tx, query: ReturnType<typeof sql>): Promise<number> {
  const [row] = await rows<{ id: number }>(tx, query);
  requireThat(row, "SEED_IDENTITY_CONFLICT");
  return row.id;
}

/** Only the authorized release operator calls this bootstrap. All children and
 * the initial grant commit together, so a retry never touches an existing sale. */
export async function installCfp2026(
  tenant: string,
  commissioner: string,
  database: Pick<typeof db, "transaction"> = db,
) {
  requireThat(tenant.trim() && commissioner.trim(), "INVALID_SEED_IDENTITY");
  return database.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(14812026, 14)`);
    const [existing] = await rows<{
      id: number;
      adapter: string | null;
      tenant_id: string | null;
    }>(
      tx,
      sql`
      select c.id, a.adapter,a.tenant_id from calcuttas c left join agent_competitions a on a.pool_id=c.id
      where c.name='Calcutta XIV' or (c.year=2026 and c.competition_format='CFP_POSTSEASON') order by c.id`,
    );
    if (existing) {
      requireThat(
        existing.adapter === CFP_2026.id && existing.tenant_id === tenant,
        "EXISTING_POOL_CONFLICT",
      );
      return existing.id;
    }
    await tx.execute(
      sql`insert into seasons(year,label) values (2026,'2026 Season') on conflict(year) do nothing`,
    );
    const seasonId = await id(tx, sql`select id from seasons where year=2026`);
    const poolId = await id(
      tx,
      sql`insert into calcuttas(season_id,name,year,sport,competition_format,status,is_canonical)
      values(${seasonId},'Calcutta XIV',2026,'CFB','CFP_POSTSEASON','active',false) returning id`,
    );
    await tx.execute(
      sql`insert into agent_competitions(pool_id,tenant_id,adapter) values(${poolId},${tenant},${CFP_2026.id})`,
    );
    await tx.execute(sql`insert into agent_pool_grants(pool_id,tenant_id,principal_id,role)
      values(${poolId},${tenant},${commissioner},'commissioner')`);
    if (process.env.CALCUTTA_AGENT_PUBLIC_RESULTS === "true") {
      for (const reader of [
        "transport:public",
        "transport:oauth-reader",
        "transport:shared-reader",
      ])
        await tx.execute(
          sql`insert into agent_pool_grants(pool_id,tenant_id,principal_id,role) values(${poolId},${tenant},${reader},'observer')`,
        );
    }
    const auctionId = await id(
      tx,
      sql`insert into auction_sessions(calcutta_id) values(${poolId}) returning id`,
    );
    const calendarId = await id(
      tx,
      sql`insert into calcutta_calendars(calcutta_id,format,schedule_state)
      values(${poolId},'cfp_single_elimination','loaded') returning id`,
    );
    const participants = new Map<string, number>();
    for (const [index, [name, conf]] of CFP_FIELD.entries()) {
      const providerId = Object.keys(espnTeams).find(
        (key) => espnTeams[key] === name,
      )!;
      const mappings = await rows<{ id: number }>(
        tx,
        sql`select distinct t.id from provider_team_identities i join teams t on t.id=i.team_id
        where i.sport='CFB' and t.sport='CFB' and i.provider='espn' and i.provider_team_id=${providerId}`,
      );
      requireThat(mappings.length <= 1, "AMBIGUOUS_PROVIDER_TEAM");
      if (!mappings.length)
        await tx.execute(
          sql`insert into teams(sport,name,conference,division) values('CFB',${name},${conf},'FBS') on conflict(sport,name) do nothing`,
        );
      const teamId =
        mappings[0]?.id ??
        (await id(
          tx,
          sql`select id from teams where sport='CFB' and name=${name}`,
        ));
      await tx.execute(sql`insert into provider_team_identities(sport,competition,provider,provider_team_id,team_id,canonical_name)
        values('CFB','CFP_POSTSEASON','espn',${providerId},${teamId},${name}) on conflict do nothing`);
      const entryId = await id(
        tx,
        sql`insert into calcutta_entries(calcutta_id,team_id,metadata)
        values(${poolId},${teamId},${JSON.stringify({ engineTeam: name, seed: index + 1 })}::jsonb) returning id`,
      );
      await tx.execute(sql`insert into auction_lots(auction_id,external_id,display_name,entry_id,metadata) values(
        ${auctionId},${"entry-" + entryId},${name},${entryId},${JSON.stringify({ seed: index + 1, sport: "CFB" })}::jsonb)`);
      participants.set(
        name,
        await id(
          tx,
          sql`insert into calendar_participants(calendar_id,team_id,seed) values(${calendarId},${teamId},${index + 1}) returning id`,
        ),
      );
    }
    for (const rule of CFP_DEFAULT_RULES)
      await tx.execute(sql`insert into calcutta_rules(calcutta_id,rule_name,rule_type,value,calculation)
      values(${poolId},${rule.id},'points',${rule.points},'points')`);
    const rules = await rows<{
      ruleName: string;
      ruleType: string;
      value: string;
      active: boolean;
    }>(
      tx,
      sql`select rule_name as "ruleName",rule_type as "ruleType",value,active from calcutta_rules where calcutta_id=${poolId}`,
    );
    parseCfpRules(rules);
    const slots = new Map<string, number>();
    for (const [index, stage] of [
      "first_round",
      "quarterfinal",
      "semifinal",
      "championship",
    ].entries()) {
      const round = await id(
        tx,
        sql`insert into calendar_rounds(calendar_id,sequence,name,kind) values(${calendarId},${index + 1},${stage},'bracket') returning id`,
      );
      for (const [number, slot] of CFP_2026.slots
        .filter((s) => s.stage === stage)
        .entries()) {
        const sides = slot.sides.map((s) =>
          "team" in s
            ? { participant: participants.get(s.team)!, source: null }
            : { participant: null, source: slots.get(s.winnerOf)! },
        );
        const [home, away] = [sides[0]!, sides[1]!];
        const slotId = await id(
          tx,
          sql`insert into calendar_slots(round_id,slot_number,home_source_slot_id,away_source_slot_id)
          values(${round},${number + 1},${home.source},${away.source}) returning id`,
        );
        slots.set(slot.id, slotId);
        for (const [n, side] of sides.entries())
          await tx.execute(sql`insert into calendar_slot_candidates(slot_id,participant_id,source_slot_id,designation)
          values(${slotId},${side.participant},${side.source},${n === 0 ? "home" : "away"})`);
        await tx.execute(
          sql`insert into calendar_series(slot_id,best_of) values(${slotId},1)`,
        );
        const game = await id(
          tx,
          sql`insert into calendar_games(slot_id,game_number,home_participant_id,away_participant_id,neutral_site)
          values(${slotId},1,${home.participant},${away.participant},${slot.neutral}) returning id`,
        );
        await tx.execute(sql`insert into agent_game_bindings(pool_id,slot_key,calendar_game_id,provider,provider_event_id)
          values(${poolId},${slot.id},${game},'espn',${espnSlots[slot.id]!})`);
      }
    }
    await recordRevision(
      tx,
      await project(tx, { id: commissioner }, poolId),
      "installation",
    );
    return poolId;
  });
}
