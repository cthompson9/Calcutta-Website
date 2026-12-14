import { randomUUID } from "node:crypto";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  rows,
  digest,
  requireThat,
  type Tx,
  CapabilityError,
} from "../../engine/db";
import { preparePublication } from "../../engine/publication";
import { packDistribution } from "../../engine/artifact";
import { grantFor, project } from "../../engine/agent/projection";
import { recordRevision } from "../../engine/agent/history";
import { withMtmPoolLease, type MtmLease } from "../../mtmPipeline";
import { CFP_2026 } from "./config";
import { forecast, modelEvidence } from "./forecast";
import { fetchScoreboards, fetchMarketEvidence } from "./markets";
import { storeActuals } from "./refresh";
import { valuation } from "./service";
type Job = {
  id: string;
  pool_id: number;
  requested_by: string;
  kind: "refresh_actuals" | "recalculate_mtm";
  lease_token: string;
};
const version = "cfp-2026-v1";
async function assertJob(tx: Tx, job: Job) {
  const [fence] = await rows(
    tx,
    sql`select 1 from agent_jobs where id=${job.id} and pool_id=${job.pool_id} and status='running'
    and lease_token=${job.lease_token} and lease_until>clock_timestamp() for update`,
  );
  requireThat(fence, "JOB_LEASE_LOST");
  if (job.kind !== "refresh_actuals" || job.requested_by !== "scheduler:cfp") {
    requireThat(
      (await grantFor(tx, { id: job.requested_by }, job.pool_id, true)).role ===
        "commissioner",
      "FORBIDDEN",
      403,
    );
  }
}
async function finish(tx: Tx, job: Job) {
  await tx.execute(
    sql`update agent_jobs set status='succeeded',finished_at=now(),lease_until=null where id=${job.id} and lease_token=${job.lease_token}`,
  );
}
async function publish(
  job: Job,
  lease: MtmLease,
  feed: Awaited<ReturnType<typeof fetchScoreboards>>,
) {
  const principal = { id: job.requested_by },
    poolId = job.pool_id;
  const before = await db.transaction(async (tx) => {
    await assertJob(tx, job);
    await storeActuals(tx, poolId, feed);
    return project(tx, principal, poolId);
  });
  const inputs = await fetchMarketEvidence(
    feed,
    before.finals.map((g) => g.slotId),
  );
  const marketHash = digest({
      quotes: inputs.quotes.map(({ raw, sourceUrl, ...q }) => q),
      lines: inputs.lines,
    }),
    modelHash = digest(modelEvidence);
  const key = {
    poolId,
    actualsHash: before.actualsHash,
    marketHash,
    modelHash,
    rulesHash: before.rulesHash,
    engineVersion: version,
  };
  const seed = parseInt(digest(key).slice(0, 7), 16),
    models = forecast(inputs.lines, inputs.quotes);
  const candidate = valuation({
    finals: before.finals,
    rules: before.parsedRules,
    ...models,
    draws: 8,
    seed,
  });
  const audit = valuation({
    finals: before.finals,
    rules: before.parsedRules,
    ...models,
    draws: 4,
    seed: seed ^ 91827,
  });
  const teams = CFP_2026.teams.map((t) => t.id);
  const delta = Math.max(
    ...teams.map((t) =>
      Math.abs(candidate.expected.shares![t]! - audit.expected.shares![t]!),
    ),
  );
  const residual = Math.max(
    0,
    ...candidate.calibration.diagnostics.map((d) => d.outsideBand),
  );
  const fatalReasons: string[] = [];
  if (delta > 0.005) fatalReasons.push("SCORE_SAMPLING_UNSTABLE");
  if (
    residual > 0.04 ||
    candidate.calibration.diagnostics.some((d) => d.status !== "evaluated")
  )
    fatalReasons.push("MARKET_FIT_FAILED");
  if (candidate.calibration.converged === false)
    fatalReasons.push("SOLVER_NOT_CONVERGED");
  const quality = {
    converged: candidate.calibration.converged,
    fatalReasons,
    warnings: [] as string[],
  };
  const artifact = packDistribution(candidate.distribution, teams);
  await lease.assertOwned();
  return db.transaction(async (tx) => {
    await assertJob(tx, job);
    await tx.execute(
      sql`select pool_id from agent_competitions where pool_id=${poolId} for update`,
    );
    const [fence] = await rows(
      tx,
      sql`select 1 from mtm_job_leases where pool_id=${poolId} and owner_token=${lease.ownerToken} and run_id=${lease.runId} and lease_until>clock_timestamp() for update`,
    );
    requireThat(fence, "PUBLICATION_LEASE_LOST");
    const now = await project(tx, principal, poolId);
    requireThat(
      now.pool.current_snapshot_id === before.pool.current_snapshot_id &&
        now.pool.market_hash === before.pool.market_hash &&
        now.pool.model_hash === before.pool.model_hash,
      "STALE_CONTEXT",
    );
    requireThat(
      now.actualsHash === before.actualsHash &&
        now.rulesHash === before.rulesHash,
      "STALE_CONTEXT",
    );
    const evidence = {
      ...key,
      sourceCutoff: inputs.fetchedAt,
      history: modelEvidence.inputSha256,
    };
    const diagnostics = {
      ...quality,
      scoreDelta: delta,
      outsideBand: residual,
      markets: candidate.calibration.diagnostics,
      holdout: modelEvidence.metrics,
      scoreDraws: 8,
      winnerPaths: candidate.winnerPathCount,
    };
    const valid = !fatalReasons.length;
    if (valid)
      preparePublication(
        { key, distribution: candidate.distribution, teamIds: teams, quality },
        key,
      );
    const [snap] = await rows<{ id: number }>(
      tx,
      sql`insert into mtm_snapshot(pool_id,as_of,as_of_hour,trigger,status,method_version,diagnostics,state_json,input_provenance,path_count,random_seed,input_hash,calibration_status,run_kind)
      values(${poolId},${inputs.fetchedAt},date_trunc('hour',${inputs.fetchedAt}::timestamptz),'manual',${valid ? "ok" : "failed"},${version},${JSON.stringify(diagnostics)}::jsonb,
      ${JSON.stringify(valid ? { artifact } : null)}::jsonb,${JSON.stringify(evidence)}::jsonb,${candidate.winnerPathCount},${seed},${digest(key)},${valid ? "good" : "insufficient"},'manual') returning id`,
    );
    const sid = snap!.id;
    for (const q of inputs.quotes)
      await tx.execute(sql`insert into mtm_market_quote(snapshot_id,source,source_url,series,market_ticker,team,yes_bid,yes_ask,reference_price,fetched_at,raw_quote,selection_method)
      values(${sid},${q.source},${q.sourceUrl},${q.kind},${q.ticker},${q.team},${q.kind === "champion" ? q.lower : null},${q.kind === "champion" ? q.upper : null},${q.mark},${inputs.fetchedAt},${JSON.stringify(q.raw)}::jsonb,${q.kind === "champion" ? "midpoint" : "two_sided_devig"})`);
    if (valid) {
      for (const e of now.entries) {
        const share = candidate.expected.shares![e.team]!;
        await tx.execute(
          sql`insert into mtm_entry_valuation(snapshot_id,entry_id,expected_share,expected_payout,expected_points) values(${sid},${e.id},${share},${(share * now.potCents) / 100},${share * 100})`,
        );
      }
      await tx.execute(
        sql`update agent_competitions set current_snapshot_id=${sid},market_hash=${marketHash},model_hash=${modelHash} where pool_id=${poolId}`,
      );
      await finish(tx, job);
      await recordRevision(
        tx,
        await project(tx, principal, poolId),
        "official_valuation",
      );
    } else {
      await tx.execute(
        sql`update agent_jobs set status='failed',detail=${fatalReasons.join(",")},finished_at=now(),lease_until=null where id=${job.id}`,
      );
    }
    return { snapshotId: sid, valid };
  });
}
export async function runNextJob(pool?: number) {
  const token = randomUUID();
  const [job] = await db.transaction((tx) =>
    rows<Job>(
      tx,
      sql`with next as (
    select j.id from agent_jobs j join agent_competitions a on a.pool_id=j.pool_id where a.adapter=${CFP_2026.id} and
    (j.status='queued' or (j.status='running' and j.lease_until<clock_timestamp())) ${pool ? sql`and j.pool_id=${pool}` : sql.raw("")}
    order by j.requested_at for update of j skip locked limit 1)
    update agent_jobs j set status='running',lease_token=${token},lease_until=now()+interval '5 minutes',attempts=attempts+1 from next where j.id=next.id returning j.*`,
    ),
  );
  if (!job) return null;
  try {
    await db.transaction((tx) => assertJob(tx, job));
    const feed = await fetchScoreboards();
    if (job.kind === "refresh_actuals") {
      await db.transaction(async (tx) => {
        await assertJob(tx, job);
        await storeActuals(tx, job.pool_id, feed);
        await recordRevision(
          tx,
          await project(tx, { id: "transport:commissioner" }, job.pool_id),
          "actuals",
        );
        await finish(tx, job);
      });
    } else {
      const owned = await withMtmPoolLease(job.pool_id, (lease) =>
        publish(job, lease, feed),
      );
      requireThat(owned.acquired, "VALUATION_BUSY");
    }
  } catch (error) {
    const code =
      error instanceof CapabilityError
        ? error.code
        : "PROVIDER_OR_MODEL_FAILURE";
    await db.execute(
      sql`update agent_jobs set status='failed',detail=${code},finished_at=now() where id=${job.id} and lease_token=${token} and status='running'`,
    );
  }
  return job.id;
}
export async function scheduleDueActuals(now = new Date()) {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "numeric",
      hourCycle: "h23",
    }).format(now),
  );
  const t = now.getTime(),
    times = CFP_2026.slots.map((s) => Date.parse(s.kickoffAt!));
  const gameWindow = times.some((k) => t >= k && t <= k + 8 * 3600000),
    correction =
      hour === 1 &&
      t >= Math.min(...times) &&
      t <= Math.max(...times) + 3 * 86400000;
  if (!gameWindow && !correction) return;
  await db.transaction(async (tx) => {
    for (const p of await rows<{ pool_id: number }>(
      tx,
      sql`select pool_id from agent_competitions where adapter=${CFP_2026.id} for update`,
    )) {
      const [last] = await rows<{ requested_at: Date; status: string }>(
        tx,
        sql`select requested_at,status from agent_jobs where pool_id=${p.pool_id} and kind='refresh_actuals' order by requested_at desc limit 1`,
      );
      const gap =
        last?.status === "failed"
          ? 15 * 60000
          : gameWindow
            ? 5 * 60000
            : 3600000;
      if (last && t - new Date(last.requested_at).getTime() < gap) continue;
      await tx.execute(
        sql`insert into agent_jobs(id,pool_id,kind,status,requested_by) values(${randomUUID()},${p.pool_id},'refresh_actuals','queued','scheduler:cfp') on conflict do nothing`,
      );
    }
  });
}
