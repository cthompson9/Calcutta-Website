/** Dependency-injected ordering keeps retries independent of game-window gates. */
export async function runScheduledNflRefresh(deps: {
  syncActuals: () => Promise<unknown>;
  reconcile: () => Promise<unknown>;
  revision: () => Promise<string>;
  queue: (revision: string) => Promise<{ poolIds: number[] }>;
  process: (poolIds: number[]) => Promise<unknown>;
}) {
  // A complete season fetch includes yesterday's games and late corrections.
  // Never reconcile/price against a failed or partial provider refresh.
  const actuals = await deps.syncActuals();
  const reconciliation = await deps.reconcile();
  const revision = await deps.revision();
  // Requeues failed/interrupted work even when the actuals hash is unchanged.
  const queued = await deps.queue(revision);
  // Empty means no work, not "all pools in every season".
  const processed = queued.poolIds.length ? await deps.process(queued.poolIds) : null;
  return { actuals, reconciliation, queued, processed };
}
