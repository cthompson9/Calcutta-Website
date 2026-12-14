/** Guarded rollout migration. Existing pools are never enrolled by this migration. */
export const agentCompetitionsMigration = {
  version: "0067_agent_competitions",
  sql: `
create table if not exists agent_competitions (
  pool_id integer primary key references calcuttas(id),
  tenant_id text not null,
  adapter text not null,
  current_snapshot_id integer references mtm_snapshot(id),
  market_hash text, model_hash text,
  activated_at timestamptz not null default now(),
  unique (pool_id, tenant_id)
);
create table if not exists agent_installation_previews (
 id uuid primary key, principal_id text not null, tenant_id text not null, fingerprint text not null, expires_at timestamptz not null,
 approved_at timestamptz, retry_key text, pool_id integer references agent_competitions(pool_id), receipt_id uuid unique,
 constraint agent_installation_retry_key unique(principal_id,tenant_id,retry_key)
);
create table if not exists agent_pool_grants (
  pool_id integer not null, tenant_id text not null, principal_id text not null,
  role text not null check (role in ('observer','participant','commissioner')),
  bidder_id integer references bidders(id), revoked_at timestamptz,
  primary key (pool_id, principal_id),
  foreign key(pool_id, tenant_id) references agent_competitions(pool_id, tenant_id),
  check (role <> 'participant' or bidder_id is not null)
);
create table if not exists agent_revision_history (
  pool_id integer not null references agent_competitions(pool_id), revision text not null, driver text not null,
  recorded_at timestamptz not null default clock_timestamp(), summary jsonb not null, primary key(pool_id,revision)
);
create index if not exists agent_revision_history_time on agent_revision_history(pool_id,recorded_at);
create table if not exists agent_game_bindings (
  pool_id integer not null references agent_competitions(pool_id), slot_key text not null,
  calendar_game_id integer not null unique references calendar_games(id),
  provider text not null, provider_event_id text not null, event_id integer references events(id),
  primary key(pool_id, slot_key), unique(pool_id, provider, provider_event_id)
);
create table if not exists agent_previews (
  id uuid primary key, pool_id integer not null references agent_competitions(pool_id),
  principal_id text not null, revision text not null, snapshot_id text,
  command jsonb not null, fingerprint text not null, changes jsonb not null,
  expires_at timestamptz not null, approved_by text, approved_at timestamptz,
  unique(id, pool_id, principal_id)
);
create table if not exists agent_listener_requests (
  session_id uuid not null references listener_sessions(id), request_key uuid not null, fingerprint text not null,
  preview_id uuid not null unique references agent_previews(id), primary key(session_id,request_key)
);
create table if not exists agent_receipts (
  id uuid primary key, preview_id uuid not null unique, pool_id integer not null, principal_id text not null,
  retry_key text not null, fingerprint text not null,
  response jsonb not null, created_at timestamptz not null default now(),
  unique(pool_id, principal_id, retry_key),
  foreign key(preview_id,pool_id,principal_id) references agent_previews(id,pool_id,principal_id)
);
create table if not exists agent_settlements (
  pool_id integer primary key references agent_competitions(pool_id), balances jsonb not null,
  preview_id uuid not null unique references agent_previews(id), finalized_at timestamptz not null default now()
);
create table if not exists agent_jobs (
  id uuid primary key, pool_id integer not null references agent_competitions(pool_id),
  kind text not null check(kind in ('refresh_actuals','recalculate_mtm')),
  status text not null check(status in ('queued','running','succeeded','failed')),
  requested_by text not null, lease_token uuid, lease_until timestamptz, attempts integer not null default 0,
  requested_at timestamptz not null default now(), finished_at timestamptz, detail text
);
create unique index if not exists agent_jobs_active on agent_jobs(pool_id,kind) where status in ('queued','running');
alter table calcutta_calendars drop constraint if exists cal_cal_format_ck;
alter table calcutta_calendars add constraint cal_cal_format_ck check(format in ('nfl_single_elimination','nba_seven_game','mlb_series','march_madness_64','cfp_single_elimination'));
alter table calendar_series drop constraint if exists cal_ser_best_ck;
alter table calendar_series add constraint cal_ser_best_ck check(best_of in (1,3,5,7));
create or replace function agent_check_single_game_series() returns trigger language plpgsql as $$
begin
  if new.best_of = 1 and not exists (
    select 1 from calendar_slots s join calendar_rounds r on r.id=s.round_id
    join calcutta_calendars c on c.id=r.calendar_id
    where s.id=new.slot_id and c.format='cfp_single_elimination'
  ) then raise exception 'Single game series requires CFP calendar'; end if;
  return new;
end $$;
drop trigger if exists agent_single_game_series on calendar_series;
create trigger agent_single_game_series before insert or update on calendar_series
for each row execute function agent_check_single_game_series();
`,
} as const;
