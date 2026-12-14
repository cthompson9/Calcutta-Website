import { runNextJob, scheduleDueActuals } from "../lib/adapters/cfp/jobs";
import { logger } from "../lib/logger";
export function startCompetitionWorker() {
  let busy = false,
    closed = false;
  async function tick() {
    if (busy || closed) return;
    busy = true;
    try {
      await scheduleDueActuals();
      await runNextJob();
    } catch {
      logger.error(
        "Competition worker could not complete its local queue check",
      );
    } finally {
      busy = false;
    }
  }
  const timer = setInterval(() => void tick(), 15000);
  timer.unref();
  void tick();
  return () => {
    closed = true;
    clearInterval(timer);
  };
}
