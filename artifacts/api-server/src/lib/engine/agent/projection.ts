import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { CFP_2026 } from "../../adapters/cfp/config";
import { unpackDistribution, type DistributionArtifact } from "../artifact";
import { actuals, parseCfpRules } from "../../adapters/cfp/service";
import { digest, rows, requireThat, type Tx } from "../db";
import type { Distribution, Game } from "../contracts";
import type { Capability, Portfolio, Principal, Snapshot } from "./contracts";

export type Grant = {
  role: "observer" | "participant" | "commissioner";
  bidder_id: number | null;
};
type Pool = {
  id: number;
  name: string;
  season_id: number;
  tenant_id: string;
  adapter: string;
  current_snapshot_id: number | null;
  market_hash: string | null;
  model_hash: string | null;
  activated_at: string;
  status: string;
  snapshot_date: string | null;
  failed_attempt: boolean;
  provenance: Record<string, unknown> | null;
};
type Entry = {
  id: number;
  team_id: number;
  team: string;
  name: string;
  seed: number;
};
type Position = {
  entry_id: number;
  bidder_id: number;
  name: string;
  share: string;
  cost: string;
};
type RuleRow = {
  ruleName: string;
  ruleType: string;
  value: string;
  calculation: string | null;
  condition: string | null;
  multiplier: string | null;
  active: boolean;
};
export async function grantFor(
  tx: Tx,
  principal: Principal,
  poolId: number,
  lock = false,
): Promise<Grant> {
  const [grant] = await rows<Grant>(
    tx,
    sql`select g.role,g.bidder_id from agent_pool_grants g
    join agent_competitions a on a.pool_id=g.pool_id and a.tenant_id=g.tenant_id
    where g.pool_id=${poolId} and g.principal_id=${principal.id} and g.revoked_at is null
    ${lock ? sql.raw("for share of g") : sql.raw("")}`,
  );
  requireThat(grant, "FORBIDDEN", 403);
  if (
    [
      "transport:public",
      "transport:shared-reader",
      "transport:oauth-reader",
    ].includes(principal.id)
  )
    return { role: "observer", bidder_id: null };
  return grant;
}
export async function discovery(principal: Principal) {
  return db.transaction(
    (tx) =>
      rows<{ poolId: number; name: string; format: string; lifecycle: string }>(
        tx,
        sql`
    select c.id as "poolId",c.name,c.competition_format as format,c.status as lifecycle
    from agent_pool_grants g join agent_competitions a on (a.pool_id,a.tenant_id)=(g.pool_id,g.tenant_id)
    join calcuttas c on c.id=a.pool_id where g.principal_id=${principal.id} and g.revoked_at is null
    and a.adapter=${CFP_2026.id} and c.competition_format='CFP_POSTSEASON' order by c.id limit 101`,
      ),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
export async function project(
  tx: Tx,
  principal: Principal,
  poolId: number,
  withDistribution = false,
) {
  const grant = await grantFor(tx, principal, poolId);
  const [pool] = await rows<Pool>(
    tx,
    sql`select c.id,c.name,c.season_id,c.status,a.*,m.as_of as snapshot_date,m.input_provenance as provenance,
    exists(select 1 from agent_jobs j where j.pool_id=a.pool_id and j.kind='recalculate_mtm' and j.status='failed' and j.finished_at>coalesce((select max(ok.finished_at) from agent_jobs ok where ok.pool_id=a.pool_id and ok.kind=j.kind and ok.status='succeeded'),m.as_of)) as failed_attempt
    from agent_competitions a join calcuttas c on c.id=a.pool_id
    left join mtm_snapshot m on m.id=a.current_snapshot_id and m.pool_id=c.id and m.status='ok'
    where c.id=${poolId} and c.sport='CFB' and c.year=2026 and c.competition_format='CFP_POSTSEASON' and a.adapter=${CFP_2026.id}`,
  );
  requireThat(pool, "FORBIDDEN", 403);
  const entries = await rows<Entry>(
    tx,
    sql`select e.id,e.team_id,t.name,e.metadata->>'engineTeam' as team,(e.metadata->>'seed')::int as seed
    from calcutta_entries e join teams t on t.id=e.team_id where e.calcutta_id=${poolId} order by e.id`,
  );
  requireThat(
    entries.length === CFP_2026.teams.length &&
      CFP_2026.teams.every(
        (t) =>
          entries.filter((e) => e.team === t.id && e.seed === t.seed).length ===
          1,
      ),
    "INVALID_FIELD",
  );
  const rules = await rows<RuleRow>(
    tx,
    sql`select rule_name as "ruleName",rule_type as "ruleType",value,calculation,condition,multiplier,active
    from calcutta_rules where calcutta_id=${poolId} order by rule_name`,
  );
  const parsedRules = parseCfpRules(rules);
  const sources = await rows<{
    slot_key: string;
    provider_event_id: string;
    game: Game | null;
    evidence_at: string | null;
  }>(
    tx,
    sql`
    select b.slot_key,b.provider_event_id,e.source_data->'engineGame' as game,e.updated_at as evidence_at from agent_game_bindings b
    left join events e on e.id=b.event_id and e.source_event_id=b.provider_event_id and e.season_id=${pool.season_id}
      and e.competition='CFP_POSTSEASON' and e.source='espn' and e.sport='CFB'
    where b.pool_id=${poolId} order by b.slot_key`,
  );
  const finals = sources.flatMap((s) => (s.game ? [s.game] : []));
  const result = actuals(finals, parsedRules);
  const actualsHash = digest(finals),
    rulesHash = digest(parsedRules);
  const [auction] = await rows<{
    id: number;
    status: string;
    revision: number;
    current_lot_id: number | null;
    pot_cents: string;
  }>(
    tx,
    sql`
    select a.id,a.status,a.revision,a.current_lot_id,(select coalesce(sum(total_cents),0) from auction_sales s where s.auction_id=a.id)::text as pot_cents
    from auction_sessions a where a.calcutta_id=${poolId}`,
  );
  requireThat(auction, "MISSING_AUCTION");
  const positions = await rows<Position>(
    tx,
    sql`select p.entry_id,p.bidder_id,b.name,sum(p.ownership_share)::text as share,sum(p.cost_basis)::text as cost
    from positions p join calcutta_entries e on e.id=p.entry_id join bidders b on b.id=p.bidder_id
    left join trades t on t.id=p.trade_id and t.entry_id=p.entry_id
    where e.calcutta_id=${poolId} and (p.source='primary' or (p.source='trade' and t.status='approved'))
    group by p.entry_id,p.bidder_id,b.name order by p.entry_id,p.bidder_id`,
  );
  const trades = await rows<{ id: number; status: string }>(
    tx,
    sql`select t.id,t.status from trades t join calcutta_entries e on e.id=t.entry_id where e.calcutta_id=${poolId} order by t.id`,
  );
  const [settlement] = await rows<{ preview_id: string }>(
    tx,
    sql`select preview_id from agent_settlements where pool_id=${poolId}`,
  );
  const roster = await rows<{
    id: number;
    name: string;
    bidder_id: number;
    share: string;
  }>(
    tx,
    sql`select c.id,c.display_name as name,o.bidder_id,o.share from auction_consortia c join auction_consortium_owners o on (o.auction_id,o.consortium_id)=(c.auction_id,c.id) where c.auction_id=${auction.id} and c.active=1 order by c.id,o.bidder_id`,
  );
  const consortiumPositions = await rows<{
    id: number;
    entry_id: number;
    share: string;
    cost: string;
  }>(
    tx,
    sql`select o.consortium_id as id,p.entry_id,sum(p.ownership_share)::text as share,sum(p.cost_basis)::text as cost from positions p join calcutta_entries e on e.id=p.entry_id and e.calcutta_id=${poolId} join auction_consortium_owners o on o.bidder_id=p.bidder_id and o.auction_id=${auction.id} left join trades t on t.id=p.trade_id and t.entry_id=p.entry_id where (p.source='primary' or (p.source='trade' and t.status='approved')) group by o.consortium_id,p.entry_id order by o.consortium_id,p.entry_id`,
  );
  const revision = digest({
    actualsHash,
    rulesHash,
    market: pool.market_hash,
    model: pool.model_hash,
    snapshot: pool.current_snapshot_id,
    failedAttempt: pool.failed_attempt,
    auction,
    entries,
    positions,
    roster,
    consortiumPositions,
    trades,
    settlement: settlement ?? null,
  });
  const potCents = Number(auction.pot_cents);
  requireThat(Number.isSafeInteger(potCents) && potCents >= 0, "INVALID_POT");
  const byEntry = new Map(entries.map((e) => [e.id, e]));
  const visible = positions.filter(
    (p) => grant.role === "commissioner" || p.bidder_id === grant.bidder_id,
  );
  const portfolios = new Map<
    string,
    { id: string; positions: Record<string, number>; cost: number }
  >();
  if (grant.bidder_id !== null)
    portfolios.set("bidder:" + grant.bidder_id, {
      id: "bidder:" + grant.bidder_id,
      positions: {},
      cost: 0,
    });
  for (const row of visible) {
    const id = "bidder:" + row.bidder_id;
    const p = portfolios.get(id) ?? { id, positions: {}, cost: 0 };
    p.positions[byEntry.get(row.entry_id)!.team] = Number(row.share);
    p.cost = Math.round((p.cost + Number(row.cost)) * 100) / 100;
    portfolios.set(id, p);
  }
  const groups = roster.filter(
    (r) => grant.role === "commissioner" || r.bidder_id === grant.bidder_id,
  );
  for (const row of groups) {
    const id = "consortium:" + row.id;
    if (portfolios.has(id)) continue;
    const lotPositions = consortiumPositions.filter((c) => c.id === row.id);
    portfolios.set(id, {
      id,
      positions: Object.fromEntries(
        lotPositions.map((c) => [
          byEntry.get(c.entry_id)!.team,
          Number(c.share),
        ]),
      ),
      cost:
        lotPositions.reduce(
          (total, c) => total + Math.round(Number(c.cost) * 100),
          0,
        ) / 100,
    });
  }
  const current =
    pool.snapshot_date !== null &&
    pool.provenance?.actualsHash === actualsHash &&
    pool.provenance?.rulesHash === rulesHash &&
    pool.provenance?.marketHash === pool.market_hash &&
    pool.provenance?.modelHash === pool.model_hash &&
    !pool.failed_attempt &&
    (result.complete ||
      Date.now() - new Date(pool.snapshot_date).getTime() <= 24 * 3600000);
  const valuationStatus: Snapshot["valuationStatus"] =
    pool.snapshot_date === null ? "unavailable" : current ? "current" : "stale";
  const capabilities: Capability[] = ["read"];
  if (!settlement && grant.role === "commissioner") {
    capabilities.push(
      "approve_trade",
      "refresh_actuals",
      "recalculate_mtm",
      "finalize_settlement",
    );
    if (auction.status !== "complete")
      capabilities.push(
        "add_consortium",
        "record_bid",
        "nominate_lot",
        "record_sale",
        "complete_auction",
      );
  }
  if (!settlement && grant.role !== "observer" && grant.bidder_id !== null)
    capabilities.push("propose_trade");
  let distribution: Distribution | null = null;
  if (current && withDistribution) {
    const [stored] = await rows<{ artifact: DistributionArtifact | null }>(
      tx,
      sql`select state_json->'artifact' as artifact from mtm_snapshot
      where id=${pool.current_snapshot_id} and pool_id=${poolId} and status='ok'`,
    );
    distribution = stored?.artifact
      ? unpackDistribution(
          stored.artifact,
          poolId,
          pool.current_snapshot_id!,
          CFP_2026.teams.map((t) => t.id),
        )
      : null;
  }
  const snapshot: Snapshot = {
    scope: {
      poolId,
      revision,
      snapshotId: pool.current_snapshot_id?.toString() ?? null,
    },
    competition: CFP_2026,
    name: pool.name,
    asOf: new Date(
      pool.snapshot_date ??
        sources.reduce(
          (last, s) =>
            s.evidence_at && Date.parse(s.evidence_at) > Date.parse(last)
              ? s.evidence_at
              : last,
          pool.activated_at,
        ),
    ).toISOString(),
    actualsRevision: actualsHash,
    valuationActualsRevision:
      typeof pool.provenance?.actualsHash === "string"
        ? pool.provenance.actualsHash
        : null,
    valuationStatus,
    warnings: current
      ? []
      : [
          valuationStatus === "stale"
            ? "The last official mark is stale."
            : "No official mark has been published.",
        ],
    pot: potCents / 100,
    portfolios: [...portfolios.values()] satisfies Portfolio[],
    distribution,
    capabilities,
  };
  return {
    pool,
    grant,
    entries,
    rules,
    parsedRules,
    sources,
    finals,
    result,
    positions,
    visible,
    auction,
    roster,
    consortiumPositions,
    groups,
    potCents,
    settled: !!settlement,
    actualsHash,
    rulesHash,
    snapshot,
  };
}
export type Projection = Awaited<ReturnType<typeof project>>;
