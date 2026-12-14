import { and, eq } from "drizzle-orm";
import { db, calcuttasTable } from "@workspace/db";
import { logger } from "../lib/logger";
import { todayInNewYork } from "../lib/newYorkTime";
import { refreshMlbResults } from "../lib/mlbRefresh";
import { startSportsRefreshSchedule } from "./sportsRefreshSchedule";
import { withScheduledSportsSlot } from "../lib/scheduledSportsState";

/** Independent of the NFL poller and never invokes MTM or publication. */
export function startMlbRefreshPoller(): () => void {
  return startSportsRefreshSchedule(async (slot) => {
    const today = todayInNewYork(slot.at);
    const year = Number(today.slice(0, 4));
    if (today < `${year}-09-15` || today > `${year}-11-15`) return;
    const pools = await db.select().from(calcuttasTable).where(and(
      eq(calcuttasTable.id, 2061),
      eq(calcuttasTable.sport, "MLB"), eq(calcuttasTable.competitionFormat, "MLB_POSTSEASON"),
      eq(calcuttasTable.year, year),
    ));
    for (const pool of pools) {
      try {
        await withScheduledSportsSlot({
          seasonId: pool.seasonId, sport: "MLB", competition: "MLB_POSTSEASON",
        }, slot, () => refreshMlbResults(pool, { force: true }));
      }
      catch (err) { logger.warn({ err, calcuttaId: pool.id }, "MLB realized results refresh failed"); }
    }
  }, (err) => logger.warn({ err }, "Scheduled MLB results refresh failed"));
}
