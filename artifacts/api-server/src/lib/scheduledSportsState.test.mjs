import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

// This test only uses the injected, isolated PostgreSQL instance.
process.env.DATABASE_URL ??= "postgres://unused:unused@127.0.0.1:1/unused";
const { withScheduledSportsSlot } = await import("./scheduledSportsState.ts");
const scope = { seasonId: 2, sport: "NFL", competition: "NFL_REGULAR_SEASON" };
const slot = (key) => ({ key, at: new Date(`${key}:00-05:00`) });

test("real unique slot claims survive restart, concurrency, failure and interrupted work", async (t) => {
  const pg = new PGlite();
  await pg.waitReady;
  t.after(() => pg.close());
  const database = drizzle(pg);
  await pg.exec(`
    CREATE TABLE refresh_job_states (
      id serial PRIMARY KEY, season_id integer NOT NULL, sport text NOT NULL,
      competition text NOT NULL, job text NOT NULL, schedule_cache jsonb,
      schedule_fetched_at timestamptz, last_game_status_signature text,
      last_attempted_at timestamptz, last_succeeded_at timestamptz,
      last_failed_at timestamptz, last_error text, last_result jsonb,
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(season_id, sport, competition, job)
    );
    INSERT INTO refresh_job_states(season_id,sport,competition,job,last_result)
      VALUES(2,'NFL','NFL_REGULAR_SEASON','standings','{"historical":"preserved"}');
  `);
  let executions = 0;
  const work = async () => { executions++; return "promoted"; };
  const first = slot("2026-12-07T01:00");
  const concurrent = await Promise.all([
    withScheduledSportsSlot(scope, first, work, database),
    withScheduledSportsSlot(scope, first, work, database),
  ]);
  assert.equal(concurrent.filter((value) => value === "promoted").length, 1);
  // Fresh invocation, no shared in-memory claims: durable state prevents replay.
  await withScheduledSportsSlot(scope, first, work, database);
  assert.equal(executions, 1);
  const failed = slot("2026-12-08T01:00");
  await assert.rejects(withScheduledSportsSlot(scope, failed, async () => {
    executions++;
    throw new Error("provider unavailable");
  }, database), /provider unavailable/);
  await withScheduledSportsSlot(scope, failed, work, database);
  assert.equal(executions, 2);
  // Crash after claim leaves no success/failure completion. Same slot stays claimed.
  await pg.exec(`INSERT INTO refresh_job_states(season_id,sport,competition,job,last_result)
    VALUES(2,'NFL','NFL_REGULAR_SEASON','scheduled-refresh:2026-12-09T01:00','{"status":"claimed"}')`);
  await withScheduledSportsSlot(scope, slot("2026-12-09T01:00"), work, database);
  assert.equal(executions, 2);
  await withScheduledSportsSlot(scope, slot("2026-12-10T01:00"), work, database);
  assert.equal(executions, 3);
  const result = await pg.query("SELECT job,last_result,last_failed_at FROM refresh_job_states ORDER BY id");
  assert.equal(result.rows.find((row) => row.job === "standings").last_result.historical, "preserved");
  assert.equal(result.rows.find((row) => row.job === "scheduled-refresh:2026-12-08T01:00").last_result.status, "failed");
  assert.ok(result.rows.find((row) => row.job === "scheduled-refresh:2026-12-08T01:00").last_failed_at);
  // The same local slot is independent across sport/season scopes.
  await withScheduledSportsSlot({ ...scope, sport: "MLB", competition: "MLB_POSTSEASON" }, first, work, database);
  await withScheduledSportsSlot({ ...scope, seasonId: 3 }, first, work, database);
  assert.equal(executions, 5);
});
