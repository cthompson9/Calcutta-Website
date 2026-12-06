import { and, eq } from "drizzle-orm";
import { db, refreshJobStatesTable } from "@workspace/db";
import { runClaimedSportsRefresh, type SportsRefreshSlot } from "../jobs/sportsRefreshSchedule";

/** Reuses the existing audit-state table; no schema migration or idle lease. */
export function withScheduledSportsSlot<T>(
  scope: { seasonId: number; sport: string; competition: string },
  slot: SportsRefreshSlot,
  run: () => Promise<T>,
  database: Pick<typeof db, "insert" | "update"> = db,
) {
  const job = (key: string) => `scheduled-refresh:${key}`;
  return runClaimedSportsRefresh(slot, {
    claim: async (key) => {
      const rows = await database.insert(refreshJobStatesTable).values({
        ...scope, job: job(key), lastAttemptedAt: new Date(),
        lastResult: { slot: key, status: "claimed" },
      }).onConflictDoNothing().returning({ id: refreshJobStatesTable.id });
      return rows.length === 1;
    },
    finish: async (key, error) => {
      const now = new Date();
      await database.update(refreshJobStatesTable).set({
        ...(error == null ? { lastSucceededAt: now } : { lastFailedAt: now }),
        lastError: error == null ? null : String(error),
        lastResult: { slot: key, status: error == null ? "completed" : "failed" },
        updatedAt: now,
      }).where(and(
        eq(refreshJobStatesTable.seasonId, scope.seasonId),
        eq(refreshJobStatesTable.sport, scope.sport),
        eq(refreshJobStatesTable.competition, scope.competition),
        eq(refreshJobStatesTable.job, job(key)),
      ));
    },
  }, run);
}
