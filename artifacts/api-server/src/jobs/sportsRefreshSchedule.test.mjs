import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  sportsRefreshSlot, nextSportsRefreshAt, startSportsRefreshSchedule, runClaimedSportsRefresh,
} from "./sportsRefreshSchedule.ts";
import { runScheduledNflRefresh } from "./scheduledNflRefresh.ts";

const date = (value) => new Date(value);
const next = (value) => nextSportsRefreshAt(date(value)).toISOString();
const slot = (value) => sportsRefreshSlot(date(value));
const flush = () => new Promise((resolve) => setImmediate(resolve));

class Clock {
  timers = new Map();
  constructor(now) { this.time = date(now).getTime(); }
  now = () => new Date(this.time);
  setTimeout = (callback, delay) => {
    const token = { unref() {} };
    this.timers.set(token, { at: this.time + delay, callback });
    return token;
  };
  clearTimeout = (token) => { this.timers.delete(token); };
  async advance(to) {
    const end = date(to).getTime();
    for (;;) {
      const first = [...this.timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!first || first[1].at > end) break;
      this.time = first[1].at;
      this.timers.delete(first[0]);
      first[1].callback();
      await flush();
    }
    this.time = end;
    await flush();
  }
  async fireLate(to) {
    this.time = date(to).getTime();
    const first = [...this.timers][0];
    this.timers.delete(first[0]);
    first[1].callback();
    await flush();
  }
}

test("exact New York times: daily 1 AM and Sunday 5 PM / 8:10 PM only", () => {
  for (const [instant, key] of [
    ["2026-12-06T06:00:00Z", "2026-12-06T01:00"],
    ["2026-12-06T22:00:00Z", "2026-12-06T17:00"],
    ["2026-12-07T01:10:00Z", "2026-12-06T20:10"],
    ["2026-12-07T06:00:00Z", "2026-12-07T01:00"],
    ["2026-07-05T05:00:00Z", "2026-07-05T01:00"],
    ["2026-07-05T21:00:00Z", "2026-07-05T17:00"],
    ["2026-07-06T00:10:00Z", "2026-07-05T20:10"],
  ]) assert.equal(slot(instant)?.key, key);
  for (const instant of [
    "2026-12-06T05:59:59Z", "2026-12-06T06:01:00Z",
    "2026-12-06T21:59:59Z", "2026-12-07T01:09:59Z",
    "2026-12-07T22:00:00Z", "2026-12-08T01:10:00Z",
  ]) assert.equal(slot(instant), null, instant);
});

test("spring DST adjusts the daily UTC time without dropping a day", () => {
  assert.equal(next("2026-03-07T06:00:00Z"), "2026-03-08T06:00:00.000Z");
  assert.equal(next("2026-03-08T06:00:00Z"), "2026-03-08T21:00:00.000Z");
  assert.equal(next("2026-03-09T00:10:00Z"), "2026-03-09T05:00:00.000Z");
});

test("fall DST runs repeated 1 AM once, then switches to standard time", () => {
  assert.equal(slot("2026-11-01T05:00:00Z")?.key, "2026-11-01T01:00");
  assert.equal(slot("2026-11-01T06:00:00Z"), null);
  assert.equal(next("2026-11-01T05:00:00Z"), "2026-11-01T22:00:00.000Z");
  assert.equal(next("2026-11-02T01:10:00Z"), "2026-11-02T06:00:00.000Z");
});

test("a full New York week has exactly nine scheduled executions", async () => {
  const clock = new Clock("2026-12-07T05:00:00Z");
  const keys = [];
  const stop = startSportsRefreshSchedule(async (s) => { keys.push(s.key); }, assert.fail, clock);
  await clock.advance("2026-12-14T05:00:00Z");
  assert.equal(keys.length, 9);
  assert.deepEqual(keys.slice(-3), ["2026-12-13T01:00", "2026-12-13T17:00", "2026-12-13T20:10"]);
  stop();
});

test("no startup, idle, or off-minute database callbacks; stop cancels the timer", async () => {
  const clock = new Clock("2026-12-07T05:00:00Z");
  let dbCalls = 0;
  const stop = startSportsRefreshSchedule(async () => { dbCalls++; }, assert.fail, clock);
  assert.equal(dbCalls, 0);
  assert.equal(clock.timers.size, 1);
  await clock.advance("2026-12-07T05:59:59Z");
  assert.equal(dbCalls, 0);
  await clock.advance("2026-12-07T06:00:00Z");
  assert.equal(dbCalls, 1);
  await clock.advance("2026-12-08T05:59:59Z");
  assert.equal(dbCalls, 1);
  stop();
  await clock.advance("2026-12-09T12:00:00Z");
  assert.equal(dbCalls, 1);
});

test("late timers / missed windows do not query the database to catch up", async () => {
  const clock = new Clock("2026-12-07T05:59:00Z");
  let calls = 0;
  const stop = startSportsRefreshSchedule(async () => { calls++; }, assert.fail, clock);
  await clock.fireLate("2026-12-07T06:02:00Z");
  assert.equal(calls, 0);
  await clock.advance("2026-12-08T06:00:00Z");
  assert.equal(calls, 1);
  stop();
});

function durableStore() {
  const claims = new Set();
  const outcomes = [];
  return {
    claims, outcomes,
    claim: async (key) => {
      if (claims.has(key)) return false;
      claims.add(key);
      return true;
    },
    finish: async (key, error) => { outcomes.push({ key, error }); },
  };
}

test("restart in scheduled minute and concurrent processes cannot replay a claimed slot", async () => {
  const store = durableStore();
  const clock = new Clock("2026-12-07T06:00:20Z");
  let refreshes = 0;
  const run = (s) => runClaimedSportsRefresh(s, store, async () => { refreshes++; });
  let stop = startSportsRefreshSchedule(run, assert.fail, clock);
  await clock.advance("2026-12-07T06:00:20Z");
  stop();
  stop = startSportsRefreshSchedule(run, assert.fail, clock);
  await clock.advance("2026-12-07T06:00:40Z");
  await Promise.all([run(slot("2026-12-07T06:00:00Z")), run(slot("2026-12-07T06:00:00Z"))]);
  assert.equal(refreshes, 1);
  stop();
  // Restart outside a slot does no work, even if an earlier slot was missed.
  clock.time = date("2026-12-07T07:00:00Z").getTime();
  stop = startSportsRefreshSchedule(run, assert.fail, clock);
  await clock.advance("2026-12-08T05:59:00Z");
  assert.equal(refreshes, 1);
  stop();
});

test("failed and crash-interrupted claims wait for the next scheduled slot", async () => {
  const store = durableStore();
  const first = slot("2026-12-07T06:00:00Z");
  const second = slot("2026-12-08T06:00:00Z");
  let attempts = 0;
  await assert.rejects(runClaimedSportsRefresh(first, store, async () => {
    attempts++; throw new Error("provider down");
  }), /provider down/);
  await runClaimedSportsRefresh(first, store, async () => { attempts++; });
  assert.equal(attempts, 1);
  // A claim without a finish represents an abrupt process exit.
  await store.claim(second.key);
  await runClaimedSportsRefresh(second, store, async () => { attempts++; });
  assert.equal(attempts, 1);
  await runClaimedSportsRefresh(slot("2026-12-09T06:00:00Z"), store, async () => { attempts++; });
  assert.equal(attempts, 2);
});

test("overlapping executions are skipped without a background queue or retry timer", async () => {
  const clock = new Clock("2026-12-06T21:59:00Z");
  let release;
  let calls = 0;
  const blocked = new Promise((resolve) => { release = resolve; });
  const stop = startSportsRefreshSchedule(async () => { calls++; await blocked; }, assert.fail, clock);
  await clock.advance("2026-12-07T01:11:00Z");
  assert.equal(calls, 1);
  release();
  await flush();
  assert.equal(calls, 1);
  stop();
});

test("1 AM refresh syncs complete results then reconciles and processes unchanged pending work", async () => {
  const steps = [];
  await runScheduledNflRefresh({
    syncActuals: async () => { steps.push("complete season / overnight finals"); },
    reconcile: async () => { steps.push("reconcile"); },
    revision: async () => "unchanged",
    queue: async (revision) => {
      assert.equal(revision, "unchanged");
      steps.push("recover persisted failed/running request");
      return { poolIds: [67] };
    },
    process: async (ids) => { assert.deepEqual(ids, [67]); steps.push("safe MTM"); },
  });
  assert.deepEqual(steps, [
    "complete season / overnight finals", "reconcile", "recover persisted failed/running request", "safe MTM",
  ]);
});

test("unchanged completed work never invokes the unscoped pending-work processor", async () => {
  let runs = 0;
  await runScheduledNflRefresh({
    syncActuals: async () => {}, reconcile: async () => {}, revision: async () => "done",
    queue: async () => ({ poolIds: [] }), process: async () => { runs++; },
  });
  assert.equal(runs, 0);
});

test("failed actuals fetch cannot reconcile or recalculate stale inputs", async () => {
  const forbidden = async () => assert.fail("must not price after failed results sync");
  await assert.rejects(runScheduledNflRefresh({
    syncActuals: async () => { throw new Error("partial season"); },
    reconcile: forbidden, revision: forbidden, queue: forbidden, process: forbidden,
  }), /partial season/);
});

test("production poller wiring has no interval/startup tick or old game-window gate", () => {
  for (const filename of ["nflRefreshPoller.ts", "mlbRefreshPoller.ts"]) {
    const source = readFileSync(new URL(filename, import.meta.url), "utf8");
    assert.match(source, /startSportsRefreshSchedule/);
    assert.match(source, /withScheduledSportsSlot/);
    assert.doesNotMatch(source, /setInterval|runNow|void tick\(|isNflGameInPostKickoffPollingWindow/);
  }
  const mlb = readFileSync(new URL("mlbRefreshPoller.ts", import.meta.url), "utf8");
  assert.match(mlb, /09-15/);
  assert.match(mlb, /11-15/);
  assert.match(mlb, /force: true/);
  const nfl = readFileSync(new URL("nflRefreshPoller.ts", import.meta.url), "utf8");
  assert.match(nfl, /runNflStandingsRefresh/);
  assert.match(nfl, /reconcileMtm: false/);
});
