/** Wall-clock scheduling only: this module must never import a database client. */
export type SportsRefreshSlot = { key: string; at: Date };

const formatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric", month: "2-digit", day: "2-digit",
  weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function localParts(at: Date) {
  return Object.fromEntries(formatter.formatToParts(at)
    .filter((part) => part.type !== "literal")
    .map((part) => [part.type, part.value]));
}

/** One execution per local date/time, including the repeated fall-back 1 AM. */
export function sportsRefreshSlot(at: Date): SportsRefreshSlot | null {
  const p = localParts(at);
  const time = `${p.hour}:${p.minute}`;
  if (time !== "01:00" && !(p.weekday === "Sun" && (time === "17:00" || time === "20:10"))) {
    return null;
  }
  const key = `${p.year}-${p.month}-${p.day}T${time}`;
  // New York repeats 1 AM on fall-back Sunday. Choose its first occurrence.
  const prior = localParts(new Date(at.getTime() - 60 * 60_000));
  if (`${prior.year}-${prior.month}-${prior.day}T${prior.hour}:${prior.minute}` === key) return null;
  return { key, at: new Date(Math.floor(at.getTime() / 60_000) * 60_000) };
}

/** Strictly after the supplied instant; Intl supplies the actual DST rules. */
export function nextSportsRefreshAt(after: Date): Date {
  let ms = Math.floor(after.getTime() / 60_000) * 60_000 + 60_000;
  // A daily 1 AM always exists in New York; 27 hours also covers fall-back.
  const limit = ms + 27 * 60 * 60_000;
  for (; ms < limit; ms += 60_000) {
    if (sportsRefreshSlot(new Date(ms))) return new Date(ms);
  }
  throw new Error("Could not resolve the next New York sports refresh.");
}

export type SportsScheduleClock = {
  now: () => Date;
  setTimeout: (callback: () => void, delay: number) => { unref?: () => void };
  clearTimeout: (timer: { unref?: () => void }) => void;
};

const systemClock: SportsScheduleClock = {
  now: () => new Date(),
  setTimeout: (callback, delay) => setTimeout(callback, delay),
  clearTimeout: (timer) => clearTimeout(timer as NodeJS.Timeout),
};

/**
 * Arms a single in-memory timer, with no startup refresh or idle DB checks.
 * Restarts within a scheduled minute may dispatch; the durable slot claim
 * deduplicates them. A missed minute waits for the next slot, not a catch-up.
 */
export function startSportsRefreshSchedule(
  run: (slot: SportsRefreshSlot) => Promise<void>,
  onError: (error: unknown) => void,
  clock = systemClock,
): () => void {
  let stopped = false;
  let running = false;
  let timer: ReturnType<SportsScheduleClock["setTimeout"]> | undefined;
  const dispatched = new Set<string>();
  function arm() {
    if (stopped) return;
    const now = clock.now();
    const current = sportsRefreshSlot(now);
    const next = current && !dispatched.has(current.key) ? now : nextSportsRefreshAt(now);
    timer = clock.setTimeout(() => {
      if (stopped) return;
      const slot = sportsRefreshSlot(clock.now());
      if (slot && !dispatched.has(slot.key)) {
        dispatched.add(slot.key);
        if (dispatched.size > 64) dispatched.delete(dispatched.values().next().value!);
        if (!running) {
          running = true;
          void Promise.resolve().then(() => run(slot)).catch(onError).finally(() => { running = false; });
        }
      }
      arm();
    }, Math.max(0, next.getTime() - now.getTime()));
    timer.unref?.();
  }
  arm();
  return () => {
    stopped = true;
    if (timer) clock.clearTimeout(timer);
  };
}

/** The persistent claim is made only by a dispatched scheduled refresh. */
export async function runClaimedSportsRefresh<T>(
  slot: SportsRefreshSlot,
  store: {
    claim: (key: string) => Promise<boolean>;
    finish: (key: string, error: unknown | null) => Promise<void>;
  },
  run: () => Promise<T>,
): Promise<T | undefined> {
  if (!await store.claim(slot.key)) return undefined;
  try {
    const value = await run();
    await store.finish(slot.key, null);
    return value;
  } catch (error) {
    await store.finish(slot.key, error);
    throw error;
  }
}
