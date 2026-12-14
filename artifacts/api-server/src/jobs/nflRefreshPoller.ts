import { db } from "@workspace/db";
import { logger } from "../lib/logger";
import { resolveNflStandingsRefreshSeasonYear, runNflStandingsRefresh } from "../lib/nflStandingsRefresh";
import {
  withRefreshJobLock, recordFailedRefresh, recordRefreshAttempt, recordRefreshResult,
} from "../lib/nflRefreshState";
import { resolveSeasonIdForSport } from "../lib/calcuttaContext";
import { reconcileNflCurrentMtm } from "../lib/currentMtm";
import { runFullMtmRecalculation } from "../lib/mtmRecalculation";
import {
  currentNflActualsRevision, processPendingMtmActualsRecalculations,
  requestMtmRecalculationAfterActualsCommit,
} from "../lib/mtmActualsRecalculation";
import { withScheduledSportsSlot } from "../lib/scheduledSportsState";
import { startSportsRefreshSchedule } from "./sportsRefreshSchedule";
import { runScheduledNflRefresh } from "./scheduledNflRefresh";

/** The production entry point is retained; it now schedules, never polls. */
export function startNflRefreshPoller(): () => void {
  return startSportsRefreshSchedule(async (slot) => {
    const seasonYear = await resolveNflStandingsRefreshSeasonYear();
    const seasonId = await resolveSeasonIdForSport(db, { year: seasonYear, sport: "NFL" });
    if (seasonId == null) throw new Error(`Season ${seasonYear} has no canonical NFL Calcutta.`);
    const scope = { seasonId, sport: "NFL" as const, competition: "NFL_REGULAR_SEASON" };
    await withRefreshJobLock(async () => withScheduledSportsSlot(scope, slot, async () => {
      await recordRefreshAttempt(scope);
      try {
        const result = await runScheduledNflRefresh({
          syncActuals: () => runNflStandingsRefresh({
            seasonYear, requestedBy: "scheduled_refresh", reconcileMtm: false,
          }),
          reconcile: () => reconcileNflCurrentMtm({ seasonId }),
          revision: () => currentNflActualsRevision(seasonId),
          queue: (revision) => requestMtmRecalculationAfterActualsCommit({ seasonId, revision }),
          process: (poolIds) => processPendingMtmActualsRecalculations({
            poolIds,
            currentRevision: () => currentNflActualsRevision(seasonId),
            run: async (poolId) => { await runFullMtmRecalculation({
              seasonYear, calcuttaId: poolId, trigger: "scheduled",
            }); },
          }),
        });
        await recordRefreshResult(scope, { ran: true, scheduledSlot: slot.key, ...result });
      } catch (error) {
        await recordFailedRefresh(scope, error);
        throw error;
      }
    }), scope);
  }, (error) => logger.warn({
    error: error instanceof Error ? error.message : String(error),
  }, "Scheduled NFL refresh failed; retry waits for the next scheduled refresh"));
}
