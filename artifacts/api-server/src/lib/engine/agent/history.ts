import { sql } from "drizzle-orm";
import { rows, requireThat, type Tx } from "../db";
import type { Projection } from "./projection";
type State = {
  actuals: string;
  official: string | null;
  potCents: number;
  marks: Record<string, number>;
  positions: {
    entry_id: number;
    bidder_id: number;
    share: string;
    cost: string;
  }[];
  groups: { id: number; entry_id: number; share: string; cost: string }[];
  current: boolean;
};
async function state(tx: Tx, p: Projection): Promise<State> {
  const marks = await rows<{ entry_id: number; expected_share: string }>(
    tx,
    sql`select v.entry_id,v.expected_share from mtm_entry_valuation v join mtm_snapshot m on m.id=v.snapshot_id and m.pool_id=${p.pool.id} where v.snapshot_id=${p.pool.current_snapshot_id}`,
  );
  return {
    actuals: p.actualsHash,
    official: p.snapshot.scope.snapshotId,
    current: p.snapshot.valuationStatus === "current",
    potCents: p.potCents,
    marks: Object.fromEntries(
      marks.map((m) => [m.entry_id, Number(m.expected_share)]),
    ),
    positions: p.positions.map(({ entry_id, bidder_id, share, cost }) => ({
      entry_id,
      bidder_id,
      share,
      cost,
    })),
    groups: p.consortiumPositions,
  };
}
export async function recordRevision(tx: Tx, p: Projection, driver: string) {
  await tx.execute(
    sql`insert into agent_revision_history(pool_id,revision,driver,summary) values(${p.pool.id},${p.snapshot.scope.revision},${driver},${JSON.stringify(await state(tx, p))}::jsonb) on conflict(pool_id,revision) do nothing`,
  );
}
export async function readChanges(
  tx: Tx,
  p: Projection,
  request: { fromRevision?: string; since?: string; portfolioId?: string },
) {
  const { portfolioId, fromRevision, since } = request;
  if (portfolioId)
    requireThat(
      p.snapshot.portfolios.some((k) => k.id === portfolioId),
      "UNKNOWN_OR_UNAUTHORIZED_PORTFOLIO",
      403,
    );
  const [prior] = await rows<{
    summary: State;
    recorded_at: string;
    revision: string;
  }>(
    tx,
    sql`select summary,recorded_at,revision from agent_revision_history where pool_id=${p.pool.id} and ${fromRevision ? sql`revision=${fromRevision}` : sql`recorded_at<=${since!}::timestamptz`} order by recorded_at desc limit 1`,
  );
  if (!prior)
    return {
      coverage: "no_prior_revision",
      priorRevision: null,
      currentRevision: p.snapshot.scope.revision,
      drivers: [],
      netChangeCents: null,
      detail:
        "No recorded revision exists at or before the specified baseline. Historical attribution is unavailable for this interval.",
    };
  const now = await state(tx, p),
    prev = prior.summary;
  const drivers = await rows<{ driver: string }>(
    tx,
    sql`select distinct driver from agent_revision_history where pool_id=${p.pool.id} and recorded_at>${prior.recorded_at} order by driver`,
  );
  const id = Number(portfolioId?.split(":")[1]);
  const book = (s: State) =>
    portfolioId?.startsWith("consortium:")
      ? s.groups.filter((x) => x.id === id)
      : s.positions.filter((x) => x.bidder_id === id);
  const value = (holdings: ReturnType<typeof book>, market: State) =>
    holdings.reduce(
      (n, h) =>
        n +
        Number(h.share) * (market.marks[h.entry_id] ?? 0) * market.potCents -
        Math.round(Number(h.cost) * 100),
      0,
    );
  const comparable = portfolioId !== undefined && prev.current && now.current;
  const start = comparable ? Math.round(value(book(prev), prev)) : null,
    end = comparable ? Math.round(value(book(now), now)) : null;
  const frozen = comparable ? Math.round(value(book(prev), now)) : null;
  return {
    coverage: "recorded_engine_revisions",
    priorRevision: prior.revision,
    currentRevision: p.snapshot.scope.revision,
    priorAsOf: prior.recorded_at,
    drivers: drivers.map((x) => x.driver),
    actualsChanged: prev.actuals !== now.actuals,
    priorSnapshotId: prev.official,
    currentSnapshotId: now.official,
    priorNetCents: start,
    currentNetCents: end,
    netChangeCents: start !== null && end !== null ? end - start : null,
    markAndPotChangeCents:
      start !== null && frozen !== null ? frozen - start : null,
    positionAndCostChangeCents:
      end !== null && frozen !== null ? end - frozen : null,
  };
}
