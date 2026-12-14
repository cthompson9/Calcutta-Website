-- Calcutta production schema baseline captured 2026-12-14 UTC via pg_dump --schema-only.
--
-- PostgreSQL database dump
--

\restrict 8a55xWfR7UEIAfKfSnSHyga465dcnHdz64lXNhlLqv3j7g1zcRCail8M8d0Cwfx

-- Dumped from database version 16.16 (529ab33)
-- Dumped by pg_dump version 16.10

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA public;


--
-- Name: cal_calendar_integrity_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cal_calendar_integrity_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    begin
      if tg_table_name = 'calcutta_entries' then
        if exists (
          select 1 from calendar_participants p
          where p.team_id=old.team_id
            and p.calendar_id in (
              select id from calcutta_calendars where calcutta_id=old.calcutta_id
            )
        ) then raise exception 'Calcutta entry is referenced by a calendar participant'; end if;
      elsif tg_table_name = 'calcutta_calendars' then
        if new.calcutta_id is distinct from old.calcutta_id then
          raise exception 'calendar Calcutta is immutable';
        end if;
      elsif tg_table_name = 'calendar_rounds' then
        if new.calendar_id is distinct from old.calendar_id then
          raise exception 'round calendar is immutable';
        end if;
      elsif tg_table_name = 'calendar_slots' then
        if new.round_id is distinct from old.round_id then
          raise exception 'slot round is immutable';
        end if;
      elsif tg_table_name = 'calendar_participants' then
        if new.calendar_id is distinct from old.calendar_id then
          raise exception 'participant calendar is immutable';
        end if;
      elsif tg_table_name = 'calendar_projection_snapshots' then
        if new.slot_id is distinct from old.slot_id
          or new.mtm_snapshot_id is distinct from old.mtm_snapshot_id then
          raise exception 'projection identity is immutable';
        end if;
      elsif tg_table_name = 'calendar_projection_candidates' then
        if new.projection_id is distinct from old.projection_id
          or new.participant_id is distinct from old.participant_id then
          raise exception 'projection candidate identity is immutable';
        end if;
      elsif tg_table_name = 'mtm_snapshot' then
        if (
          new.status is distinct from old.status
          or new.pool_id is distinct from old.pool_id
        ) and exists (
          select 1 from calendar_projection_snapshots where mtm_snapshot_id=old.id
        ) then
          raise exception 'referenced MTM snapshot identity/status is immutable';
        end if;
      end if;
      if tg_op = 'DELETE' then return old; else return new; end if;
    end $$;


--
-- Name: cal_projection_set_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cal_projection_set_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    declare pid integer; pstatus text; preason text; n integer; total numeric; clinched integer;
    begin
      if tg_table_name = 'calendar_projection_candidates' then
        if tg_op = 'DELETE' then pid := old.projection_id; else pid := new.projection_id; end if;
      else
        if tg_op = 'DELETE' then pid := old.id; else pid := new.id; end if;
      end if;
      select status, unavailable_reason into pstatus, preason
      from calendar_projection_snapshots
      where id=pid;
      if pstatus is null then
        if tg_op = 'DELETE' then return old; else return new; end if;
      end if;
      select
        count(*),
        coalesce(sum(probability), 0),
        count(*) filter (where exact_slot_clinched)
      into n, total, clinched
      from calendar_projection_candidates
      where projection_id=pid;
      if pstatus = 'available' then
        if preason is not null then
          raise exception 'available projection reason must be null';
        end if;
        if n < 1 or total <> 1 then
          raise exception 'available projection requires candidate probabilities summing exactly to one';
        end if;
        if clinched > 1 then
          raise exception 'projection may have at most one clinched candidate';
        end if;
      elsif pstatus = 'unavailable' then
        if preason is null or btrim(preason) = '' then
          raise exception 'unavailable projection requires a nonblank reason';
        end if;
        if n <> 0 then
          raise exception 'unavailable projection cannot have candidates';
        end if;
      end if;
      if tg_op = 'DELETE' then return old; else return new; end if;
    end $$;


--
-- Name: cal_validate_calendar_links(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cal_validate_calendar_links() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    declare target_cal integer; parent_cal integer; participant_cal integer; team_cal integer; snapshot_pool integer; snapshot_status text;
    begin
      if tg_table_name = 'calendar_participants' then
        target_cal := new.calendar_id;
        if not exists (select 1 from calcutta_entries e join calcutta_calendars c on c.calcutta_id=e.calcutta_id where c.id=target_cal and e.team_id=new.team_id) then
          raise exception 'participant team is not entered in this Calcutta';
        end if;
      elsif tg_table_name = 'calendar_slots' then
        select r.calendar_id into target_cal from calendar_rounds r where r.id=new.round_id;
        if new.home_source_slot_id is not null and (select r.calendar_id from calendar_rounds r join calendar_slots s on s.round_id=r.id where s.id=new.home_source_slot_id) <> target_cal then raise exception 'cross-calendar home source slot'; end if;
        if new.away_source_slot_id is not null and (select r.calendar_id from calendar_rounds r join calendar_slots s on s.round_id=r.id where s.id=new.away_source_slot_id) <> target_cal then raise exception 'cross-calendar away source slot'; end if;
      elsif tg_table_name = 'calendar_slot_candidates' then
        select r.calendar_id into target_cal from calendar_rounds r join calendar_slots s on s.round_id=r.id where s.id=new.slot_id;
        if new.participant_id is not null and (select p.calendar_id from calendar_participants p where p.id=new.participant_id) <> target_cal then raise exception 'cross-calendar participant candidate'; end if;
        if new.source_slot_id is not null and (select r.calendar_id from calendar_rounds r join calendar_slots s on s.round_id=r.id where s.id=new.source_slot_id) <> target_cal then raise exception 'cross-calendar source candidate'; end if;
      elsif tg_table_name = 'calendar_games' then
        select r.calendar_id into target_cal from calendar_rounds r join calendar_slots s on s.round_id=r.id where s.id=new.slot_id;
        if new.home_participant_id is not null and (select p.calendar_id from calendar_participants p where p.id=new.home_participant_id) <> target_cal then raise exception 'cross-calendar home participant'; end if;
        if new.away_participant_id is not null and (select p.calendar_id from calendar_participants p where p.id=new.away_participant_id) <> target_cal then raise exception 'cross-calendar away participant'; end if;
      elsif tg_table_name = 'calendar_contingent_games' then
        select r.calendar_id into target_cal from calendar_rounds r join calendar_slots s on s.round_id=r.id join calendar_games g on g.slot_id=s.id where g.id=new.game_id;
        if (select r.calendar_id from calendar_rounds r join calendar_slots s on s.round_id=r.id where s.id=new.prerequisite_slot_id) <> target_cal then raise exception 'cross-calendar contingent prerequisite'; end if;
      elsif tg_table_name = 'calendar_projection_snapshots' then
        select r.calendar_id into target_cal from calendar_rounds r join calendar_slots s on s.round_id=r.id where s.id=new.slot_id;
        select m.pool_id, m.status into snapshot_pool, snapshot_status from mtm_snapshot m where m.id=new.mtm_snapshot_id;
        if snapshot_status is distinct from 'ok' then raise exception 'projection requires successful MTM snapshot'; end if;
        if snapshot_pool is distinct from (select calcutta_id from calcutta_calendars where id=target_cal) then raise exception 'projection MTM pool does not match calendar'; end if;
      elsif tg_table_name = 'calendar_projection_candidates' then
        if (select status from calendar_projection_snapshots where id=new.projection_id) <> 'available' then raise exception 'unavailable projection cannot have candidates'; end if;
        select r.calendar_id into target_cal from calendar_rounds r join calendar_slots s on s.round_id=r.id join calendar_projection_snapshots p on p.slot_id=s.id where p.id=new.projection_id;
        if (select calendar_id from calendar_participants where id=new.participant_id) <> target_cal then raise exception 'cross-calendar projection candidate'; end if;
      end if;
      return new;
    end $$;


--
-- Name: enforce_normalized_entry_ownership_total(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_normalized_entry_ownership_total() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    declare t numeric;
    begin
      select coalesce(sum(share),0) into t from normalized_positions
        where entry_id=coalesce(new.entry_id,old.entry_id);
      if t <> 1.000000 then
        raise exception 'normalized entry % ownership must net exactly 1.000000, got %',
          coalesce(new.entry_id,old.entry_id),t using errcode='23514';
      end if;
      return null;
    end $$;


--
-- Name: enforce_positions_entry_ownership_total(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_positions_entry_ownership_total() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    declare
      checked_entry_id integer;
      signed_total numeric;
    begin
      foreach checked_entry_id in array array[
        case when tg_op in ('INSERT', 'UPDATE') then new.entry_id end,
        case when tg_op in ('DELETE', 'UPDATE') then old.entry_id end
      ]
      loop
        if checked_entry_id is null then
          continue;
        end if;

        select sum(ownership_share)
          into signed_total
        from positions
        where entry_id = checked_entry_id;

        -- Empty ledgers are allowed while an entry is being set up. Every
        -- nonempty ledger, including one with signed trade legs, must net 100%.
        if signed_total is not null and signed_total <> 1.0000::numeric then
          raise exception
            'Positions for entry % must net exactly 1.0000; received %',
            checked_entry_id, signed_total
            using errcode = '23514';
        end if;
      end loop;

      return null;
    end
    $$;


--
-- Name: mtm_admin_attempt_delete_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mtm_admin_attempt_delete_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    begin
      if current_setting('app.mtm_attempt_delete', true) is distinct from 'on' then
        raise exception 'MTM valuation records are append-only outside an authorized attempt deletion';
      end if;
      if tg_table_name = 'mtm_valuation_version' then
        if old.status = 'current' then
          raise exception 'Current MTM valuation versions cannot be deleted';
        end if;
      end if;
      return old;
    end $$;


--
-- Name: mtm_current_payload_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mtm_current_payload_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    declare
      old_snapshot_id integer;
      new_snapshot_id integer;
    begin
      old_snapshot_id := case when tg_op = 'INSERT' then null else old.snapshot_id end;
      new_snapshot_id := case when tg_op = 'DELETE' then null else new.snapshot_id end;
      if exists (
        select 1 from mtm_valuation_version
        where source_snapshot_id in (old_snapshot_id, new_snapshot_id)
      ) then
        raise exception 'MTM valuation payload for a versioned source is immutable';
      end if;
      return case when tg_op = 'DELETE' then old else new end;
    end $$;


--
-- Name: mtm_current_source_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mtm_current_source_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    begin
      if exists (
        select 1 from mtm_valuation_version
        where source_snapshot_id = old.id
      ) then
        raise exception 'An MTM snapshot referenced by a valuation version is immutable';
      end if;
      return case when tg_op = 'DELETE' then old else new end;
    end $$;


--
-- Name: mtm_pending_replacement_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mtm_pending_replacement_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
      declare
        source_status text;
        source_method text;
        source_pool integer;
        source_pot numeric;
        pool_entries integer;
        valuation_rows integer;
        valuation_pool_rows integer;
        valuation_entries integer;
        valuation_invalid integer;
        valuation_total numeric;
        pending_games integer;
        provisional_games integer;
        missing_source integer;
        raw_source_games integer;
        mapped_source_games integer;
        noncanonical_games integer;
        actuals_json text;
      begin
        if tg_op = 'INSERT' then
          if new.status <> 'candidate' then
            raise exception 'MTM valuation versions must be inserted as candidates';
          end if;
          return new;
        end if;
        if old.status = 'candidate' and new.status not in ('current', 'superseded')
           or old.status = 'current' and new.status <> 'superseded'
           or old.status = 'superseded'
        then
          raise exception 'Invalid MTM valuation status transition';
        end if;
        if old.pool_id is distinct from new.pool_id
          or old.source_snapshot_id is distinct from new.source_snapshot_id
          or old.actuals_state_hash is distinct from new.actuals_state_hash
          or old.actuals_as_of is distinct from new.actuals_as_of
          or old.mtm_as_of is distinct from new.mtm_as_of
          or old.mark_type is distinct from new.mark_type
          or old.stale_reason is distinct from new.stale_reason
          or old.provisional_event_id is distinct from new.provisional_event_id
          or old.provisional_outcome is distinct from new.provisional_outcome
        then
          raise exception 'MTM valuation version metadata is immutable';
        end if;
        if old.status = 'candidate' and new.status = 'current' then
          select status, method_version, pool_id, (state_json->>'pot')::numeric
            into source_status, source_method, source_pool, source_pot
            from mtm_snapshot where id = new.source_snapshot_id;
          if source_status is distinct from 'ok' or source_method = 'mtm-v3-review'
             or source_pool is distinct from new.pool_id or source_pot is null or source_pot <= 0
          then
            raise exception 'Current MTM pending source must be successful and same-pool';
          end if;
          select count(*) into pool_entries from calcutta_entries where calcutta_id = new.pool_id;
          select count(*) into valuation_rows
            from mtm_entry_valuation where snapshot_id = new.source_snapshot_id;
          select count(*), count(distinct v.entry_id),
                 count(*) filter (where v.expected_payout is null or v.expected_payout::numeric < 0),
                 coalesce(sum(v.expected_payout::numeric), 0)
            into valuation_pool_rows, valuation_entries, valuation_invalid, valuation_total
            from mtm_entry_valuation v
            join calcutta_entries e on e.id = v.entry_id and e.calcutta_id = new.pool_id
           where v.snapshot_id = new.source_snapshot_id;
          if pool_entries <> 32 or valuation_rows <> 32 or valuation_pool_rows <> 32
             or valuation_entries <> 32
             or valuation_invalid <> 0 or abs(valuation_total - source_pot) > 0.01
          then
            raise exception 'Current MTM pending source valuations are incomplete or unreconciled';
          end if;
          select count(*) filter (where linkage_status = 'pending'),
                 count(*) filter (where is_provisional)
            into pending_games, provisional_games
            from mtm_valuation_game where version_id = new.id;
          if pending_games < 1 or provisional_games <> 0 or new.stale_reason is null then
            raise exception 'Pending MTM versions require pending canonical evidence';
          end if;
          select count(*) filter (
            where e.id is null
              or (
                e.home_score is not null and e.away_score is not null and (
                  g.week <> e.week
                  or g.home_team_id <> e.home_team_id
                  or g.away_team_id <> e.away_team_id
                  or g.home_score is distinct from e.home_score
                  or g.away_score is distinct from e.away_score
                  or g.outcome <> case
                    when e.home_score > e.away_score then 'home_win'
                    when e.away_score > e.home_score then 'away_win'
                    else 'tie'
                  end
                )
              )
              or (
                (e.home_score is null or e.away_score is null) and (
                  g.linkage_status <> 'pending'
                  or not exists (
                    select 1
                    from jsonb_array_elements(
                      coalesce((select input_provenance->'realized_results'
                                from mtm_snapshot where id = new.source_snapshot_id), '[]'::jsonb)
                    ) actual
                    join jsonb_array_elements(
                      coalesce((select state_json->'entries'
                                from mtm_snapshot where id = new.source_snapshot_id), '[]'::jsonb)
                    ) home_entry on home_entry->>'team' = actual->>'home'
                    join jsonb_array_elements(
                      coalesce((select state_json->'entries'
                                from mtm_snapshot where id = new.source_snapshot_id), '[]'::jsonb)
                    ) away_entry on away_entry->>'team' = actual->>'away'
                    join calcutta_entries source_home
                      on source_home.id = (home_entry->>'entry_id')::integer
                     and source_home.calcutta_id = new.pool_id
                    join calcutta_entries source_away
                      on source_away.id = (away_entry->>'entry_id')::integer
                     and source_away.calcutta_id = new.pool_id
                    where actual->>'provider' = e.source
                      and actual->>'source_id' = e.source_event_id
                      and (actual->>'week')::integer = g.week
                      and source_home.team_id = g.home_team_id
                      and source_away.team_id = g.away_team_id
                      and (actual->>'home_score')::integer = g.home_score
                      and (actual->>'away_score')::integer = g.away_score
                  )
                )
              )
          ) into noncanonical_games
          from mtm_valuation_game g
          left join events e
            on e.id = g.event_id
           and e.season_id = (select season_id from calcuttas where id = new.pool_id)
           and e.sport = 'NFL'
           and e.competition = 'NFL_REGULAR_SEASON'
          where g.version_id = new.id;
          if noncanonical_games <> 0 then
            raise exception 'Pending MTM linkage must match canonical pool events';
          end if;
          select jsonb_array_length(coalesce(
            (select input_provenance->'realized_results'
               from mtm_snapshot where id = new.source_snapshot_id),
            '[]'::jsonb
          )) into raw_source_games;
          select count(*) into mapped_source_games
            from jsonb_array_elements(
              coalesce((select input_provenance->'realized_results'
                          from mtm_snapshot where id = new.source_snapshot_id), '[]'::jsonb)
            ) actual
            join events e
              on e.season_id = (select season_id from calcuttas where id = new.pool_id)
             and e.sport = 'NFL'
             and e.competition = 'NFL_REGULAR_SEASON'
             and e.source = actual->>'provider'
             and e.source_event_id = actual->>'source_id';
          if raw_source_games <> mapped_source_games then
            raise exception 'Pending MTM source contains unmappable actuals';
          end if;
          select count(*) into missing_source
            from (
              select e.id as event_id
                from jsonb_array_elements(
                  coalesce((select input_provenance->'realized_results'
                              from mtm_snapshot where id = new.source_snapshot_id), '[]'::jsonb)
                ) actual
                join events e
                  on e.season_id = (select season_id from calcuttas where id = new.pool_id)
                 and e.sport = 'NFL'
                 and e.competition = 'NFL_REGULAR_SEASON'
                 and e.source = actual->>'provider'
                 and e.source_event_id = actual->>'source_id'
              except
              select event_id from mtm_valuation_game
               where version_id = new.id and linkage_status in ('incorporated', 'pending')
            ) missing;
          if missing_source <> 0 then
            raise exception 'Pending MTM linkage must retain every source event or same-event replacement';
          end if;
          select '[' || coalesce(string_agg(actual_json, ',' order by actual_json), '') || ']'
            into actuals_json
            from (
              select '{"game_id":' || to_jsonb(event_id::text)::text ||
                ',"week":' || week::text ||
                ',"home_team_id":' || to_jsonb(home_team_id::text)::text ||
                ',"away_team_id":' || to_jsonb(away_team_id::text)::text ||
                ',"home_score":' || home_score::text ||
                ',"away_score":' || away_score::text || '}' as actual_json
                from mtm_valuation_game where version_id = new.id
            ) canonical_actuals;
          if new.actuals_state_hash <> encode(sha256(convert_to(actuals_json, 'UTF8')), 'hex') then
            raise exception 'Current MTM pending actuals hash does not match linked canonical state';
          end if;
        end if;
        return new;
      end $$;


--
-- Name: mtm_period_selection_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mtm_period_selection_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    begin
      if tg_op = 'UPDATE' then
        raise exception 'canonical period selections are append-only: updates are rejected';
      end if;
      if tg_op = 'DELETE' then
        if current_setting('app.mtm_attempt_delete', true) is distinct from 'on' then
          raise exception 'canonical period selections are append-only: deletes are rejected';
        end if;
        return old;
      end if;
      if not exists (
        select 1
        from mtm_snapshot s
        where s.id = new.snapshot_id
          and s.status = 'ok'
          and s.pool_id = new.pool_id
      ) then
        raise exception 'canonical period selection requires a successful MTM snapshot';
      end if;
      return new;
    end $$;


--
-- Name: mtm_valuation_game_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mtm_valuation_game_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    declare
      parent_status text;
    begin
      if tg_op <> 'INSERT' then
        raise exception 'MTM valuation game linkage is append-only';
      end if;
      select status into parent_status
      from mtm_valuation_version
      where id = new.version_id;
      if parent_status is distinct from 'candidate' then
        raise exception 'MTM valuation game linkage can only be added to a candidate version';
      end if;
      return new;
    end $$;


--
-- Name: mtm_valuation_version_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mtm_valuation_version_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    declare
      source_status text;
      source_method text;
      source_pool integer;
      source_pot numeric;
      pool_entries integer;
      valuation_rows integer;
      valuation_entries integer;
      valuation_invalid integer;
      valuation_total numeric;
      source_games integer;
      raw_source_games integer;
      linked_source_games integer;
      linked_games integer;
      linked_invalid integer;
      pending_canonical_invalid integer;
      actuals_json text;
      provisional_games integer;
      pending_games integer;
      conditional_rows integer;
      conditional_entries integer;
      conditional_pool_entries integer;
      conditional_invalid integer;
      conditional_total numeric;
    begin
      if tg_op = 'INSERT' then
        if new.status <> 'candidate' then
          raise exception 'MTM valuation versions must be inserted as candidates';
        end if;
        return new;
      end if;
      if tg_op = 'DELETE' then
        raise exception 'MTM valuation versions are append-only: deletes are rejected';
      end if;
       if tg_op = 'UPDATE' then
         if not (
           (old.status = 'candidate' and new.status in ('current', 'superseded'))
           or (old.status = 'current' and new.status = 'superseded')
         ) then
           raise exception 'Invalid MTM valuation status transition';
        end if;
        if old.pool_id is distinct from new.pool_id
          or old.source_snapshot_id is distinct from new.source_snapshot_id
          or old.actuals_state_hash is distinct from new.actuals_state_hash
          or old.actuals_as_of is distinct from new.actuals_as_of
          or old.mtm_as_of is distinct from new.mtm_as_of
          or old.mark_type is distinct from new.mark_type
          or old.stale_reason is distinct from new.stale_reason
          or old.provisional_event_id is distinct from new.provisional_event_id
          or old.provisional_outcome is distinct from new.provisional_outcome
          or old.created_at is distinct from new.created_at
        then
          raise exception 'MTM valuation version metadata is immutable';
        end if;
        if old.status = 'candidate' and new.status = 'current' then
          select status, method_version, pool_id, (state_json->>'pot')::numeric
          into source_status, source_method, source_pool, source_pot
          from mtm_snapshot where id = new.source_snapshot_id;
          if source_status is distinct from 'ok'
            or source_method = 'mtm-v3-review'
            or source_pool is distinct from new.pool_id
            or source_pot is null
            or source_pot <= 0
          then
            raise exception 'Current MTM source must be a successful non-review snapshot for the same pool';
          end if;

          select count(*) into pool_entries from calcutta_entries where calcutta_id = new.pool_id;
          select count(*) into valuation_rows
          from mtm_entry_valuation
          where snapshot_id = new.source_snapshot_id;
          select count(*), count(distinct v.entry_id),
                 count(*) filter (where v.expected_payout is null or v.expected_payout::numeric < 0),
                 coalesce(sum(v.expected_payout::numeric), 0)
          into linked_source_games, valuation_entries, valuation_invalid, valuation_total
          from mtm_entry_valuation v
          join calcutta_entries e on e.id = v.entry_id and e.calcutta_id = new.pool_id
          where v.snapshot_id = new.source_snapshot_id;
          if pool_entries <> 32 or valuation_rows <> 32 or linked_source_games <> 32 or valuation_entries <> 32
            or valuation_invalid <> 0 or abs(valuation_total - source_pot) > 0.01
          then
            raise exception 'Current MTM official valuations are incomplete or do not conserve the pool';
          end if;

          select count(*),
                 count(*) filter (
                   where home_score is null or away_score is null or outcome is null
                     or outcome <> case
                       when home_score > away_score then 'home_win'
                       when away_score > home_score then 'away_win'
                       else 'tie'
                     end
                 ),
                 count(*) filter (where is_provisional),
                 count(*) filter (where linkage_status = 'pending')
          into linked_games, linked_invalid, provisional_games, pending_games
          from mtm_valuation_game where version_id = new.id;
          if linked_invalid <> 0 then
            raise exception 'Current MTM game linkage must contain complete, score-consistent finalized results';
          end if;

          with source_actuals as (
            select
              e.id as event_id,
              e.week,
              e.home_team_id,
              e.away_team_id,
              (actual->>'home_score')::integer as home_score,
              (actual->>'away_score')::integer as away_score
            from jsonb_array_elements(
              coalesce((select input_provenance->'realized_results'
                        from mtm_snapshot where id = new.source_snapshot_id), '[]'::jsonb)
            ) actual
            join events e
              on e.season_id = (select season_id from calcuttas where id = new.pool_id)
             and e.sport = 'NFL'
             and e.competition = 'NFL_REGULAR_SEASON'
             and e.source = actual->>'provider'
             and e.source_event_id = actual->>'source_id'
          ),
          linked_source as (
            select event_id, week, home_team_id, away_team_id, home_score, away_score
            from mtm_valuation_game
            where version_id = new.id and linkage_status = 'incorporated' and not is_provisional
          )
          select
            (select count(*) from source_actuals),
            (select count(*) from linked_source)
          into source_games, linked_source_games;
          select jsonb_array_length(
            coalesce((select input_provenance->'realized_results'
                      from mtm_snapshot where id = new.source_snapshot_id), '[]'::jsonb)
          ) into raw_source_games;
           if new.mark_type <> 'pending_recalculation' and
              (raw_source_games <> source_games or source_games <> linked_source_games or exists (
            with source_actuals as (
              select e.id as event_id, e.week, e.home_team_id, e.away_team_id,
                     (actual->>'home_score')::integer as home_score,
                     (actual->>'away_score')::integer as away_score
              from jsonb_array_elements(
                coalesce((select input_provenance->'realized_results'
                          from mtm_snapshot where id = new.source_snapshot_id), '[]'::jsonb)
              ) actual
              join events e
                on e.season_id = (select season_id from calcuttas where id = new.pool_id)
               and e.sport = 'NFL'
               and e.competition = 'NFL_REGULAR_SEASON'
               and e.source = actual->>'provider'
               and e.source_event_id = actual->>'source_id'
            ),
            linked_source as (
              select event_id, week, home_team_id, away_team_id, home_score, away_score
              from mtm_valuation_game
              where version_id = new.id and linkage_status = 'incorporated' and not is_provisional
            )
            select * from (
              (select * from source_actuals except select * from linked_source)
              union all
              (select * from linked_source except select * from source_actuals)
            ) differences
           )) then
            raise exception 'Current MTM incorporated game set does not exactly match the source snapshot actuals';
          end if;
           if new.mark_type = 'pending_recalculation' and exists (
             with source_actuals as (
               select e.id as event_id
               from jsonb_array_elements(
                 coalesce((select input_provenance->'realized_results'
                           from mtm_snapshot where id = new.source_snapshot_id), '[]'::jsonb)
               ) actual
               join events e
                 on e.season_id = (select season_id from calcuttas where id = new.pool_id)
                and e.sport = 'NFL'
                and e.competition = 'NFL_REGULAR_SEASON'
                and e.source = actual->>'provider'
                and e.source_event_id = actual->>'source_id'
             )
             select event_id from source_actuals
             except
             select event_id from mtm_valuation_game
             where version_id = new.id and linkage_status in ('incorporated', 'pending')
           ) then
             raise exception 'Pending MTM linkage must retain every source event or provide a same-event replacement';
           end if;

          select count(*) filter (
            where e.id is null
              or g.week <> e.week
              or g.home_team_id <> e.home_team_id
              or g.away_team_id <> e.away_team_id
              or g.home_score is distinct from e.home_score
              or g.away_score is distinct from e.away_score
          )
          into pending_canonical_invalid
          from mtm_valuation_game g
          left join events e
            on e.id = g.event_id
           and e.season_id = (select season_id from calcuttas where id = new.pool_id)
           and e.sport = 'NFL'
           and e.competition = 'NFL_REGULAR_SEASON'
          where g.version_id = new.id
            and (g.linkage_status = 'pending' or g.is_provisional);
          if pending_canonical_invalid <> 0 then
            raise exception 'Pending and provisional games must match finalized canonical pool events';
          end if;

          select '[' || coalesce(string_agg(actual_json, ',' order by actual_json), '') || ']'
          into actuals_json
          from (
            select
              '{"game_id":' || to_jsonb(event_id::text)::text ||
              ',"week":' || week::text ||
              ',"home_team_id":' || to_jsonb(home_team_id::text)::text ||
              ',"away_team_id":' || to_jsonb(away_team_id::text)::text ||
              ',"home_score":' || home_score::text ||
              ',"away_score":' || away_score::text || '}' as actual_json
            from mtm_valuation_game where version_id = new.id
          ) canonical_actuals;
          if linked_games = 0 and new.actuals_state_hash <> encode(sha256(convert_to('[]', 'UTF8')), 'hex')
            or linked_games > 0 and new.actuals_state_hash <> encode(sha256(convert_to(actuals_json, 'UTF8')), 'hex')
          then
            raise exception 'Current MTM actuals hash does not match its exact linked game state';
          end if;
          if new.mark_type = 'official' and (
            provisional_games <> 0 or pending_games <> 0
            or new.provisional_event_id is not null or new.provisional_outcome is not null
          ) then
            raise exception 'Official MTM versions cannot contain provisional or pending games';
          elsif new.mark_type = 'provisional' then
            if provisional_games <> 1 or pending_games <> 0
              or new.provisional_event_id is null or new.provisional_outcome is null
              or not exists (
                select 1 from mtm_valuation_game
                where version_id = new.id and is_provisional
                  and event_id = new.provisional_event_id
                  and outcome = new.provisional_outcome
              )
            then
              raise exception 'Provisional MTM version linkage is incomplete';
            end if;
            select count(*), count(distinct c.entry_id),
                   count(*) filter (where e.id is not null),
                   count(*) filter (
                     where c.gross_conditional is null or c.gross_conditional::numeric < 0
                       or c.gross_baseline is null or c.gross_baseline::numeric < 0
                       or c.quality_status not in ('good', 'warning')
                   ),
                   coalesce(sum(c.gross_conditional::numeric), 0)
            into conditional_rows, conditional_entries, conditional_pool_entries, conditional_invalid, conditional_total
            from mtm_game_conditional c
            left join calcutta_entries e on e.id = c.entry_id and e.calcutta_id = new.pool_id
            where c.snapshot_id = new.source_snapshot_id
              and c.event_id = new.provisional_event_id
              and c.outcome = new.provisional_outcome;
            if conditional_rows <> 32 or conditional_entries <> 32 or conditional_pool_entries <> 32
              or conditional_invalid <> 0 or abs(conditional_total - source_pot) > 0.01
            then
              raise exception 'Provisional MTM conditionals are incomplete or do not conserve the pool';
            end if;
          elsif new.mark_type = 'pending_recalculation' and (
            pending_games < 1 or provisional_games <> 0 or new.stale_reason is null
          ) then
            raise exception 'Pending MTM versions must identify pending games and a stale reason';
          end if;
        end if;
      end if;
      return new;
    end $$;


--
-- Name: populate_trade_entry_id(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.populate_trade_entry_id() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    declare
      canonical_calcutta_id integer;
      canonical_calcutta_count integer;
    begin
      if new.entry_id is null then
        select min(c.id), count(*)
          into canonical_calcutta_id, canonical_calcutta_count
        from calcuttas c
        where c.season_id = new.season_id
          and c.is_canonical = true
          and c.sport = 'NFL';

        if canonical_calcutta_count = 0 then
          insert into calcuttas (
            season_id, name, year, sport, competition_format, status, is_canonical
          )
          select
            s.id,
            s.year::text || ' NFL Calcutta',
            s.year,
            'NFL',
            'NFL_REGULAR_SEASON',
            'active',
            true
          from seasons s
          where s.id = new.season_id
          on conflict (name) do nothing;

          select min(c.id), count(*)
            into canonical_calcutta_id, canonical_calcutta_count
          from calcuttas c
          where c.season_id = new.season_id
            and c.is_canonical = true
            and c.sport = 'NFL';
        end if;

        if canonical_calcutta_count <> 1 then
          raise exception 'Cannot derive trade entry_id: season % has % canonical NFL Calcuttas',
            new.season_id, canonical_calcutta_count;
        end if;

        select ce.id
          into new.entry_id
        from calcutta_entries ce
        where ce.calcutta_id = canonical_calcutta_id
          and ce.team_id = new.team_id;

        if new.entry_id is null then
          insert into calcutta_entries (calcutta_id, team_id)
            values (canonical_calcutta_id, new.team_id)
            on conflict (calcutta_id, team_id) do nothing;

          select ce.id
            into new.entry_id
          from calcutta_entries ce
          where ce.calcutta_id = canonical_calcutta_id
            and ce.team_id = new.team_id;
        end if;
      end if;

      if new.entry_id is null or not exists (
        select 1
        from calcutta_entries ce
        inner join calcuttas c on c.id = ce.calcutta_id
        where ce.id = new.entry_id
          and c.season_id = new.season_id
          and ce.team_id = new.team_id
      ) then
        raise exception 'Trade entry_id must match its season_id and team_id';
      end if;

      return new;
    end
    $$;


--
-- Name: prevent_approved_trade_primary_position_change(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.prevent_approved_trade_primary_position_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    declare
      protected_entry_id integer;
    begin
      if tg_op = 'DELETE' then
        if old.source <> 'primary' then
          return old;
        end if;
        protected_entry_id := old.entry_id;
        if exists (
          select 1 from trades
          where entry_id = protected_entry_id and status = 'approved'
        ) then
          raise exception
            'Primary positions for entry % cannot change after an approved trade exists',
            protected_entry_id
            using errcode = '23514';
        end if;
        return old;
      end if;

      -- An UPDATE may move a primary position between entries or change its
      -- source. Protect both the source and destination ledgers in that case.
      if tg_op = 'UPDATE' and old.source = 'primary' then
        protected_entry_id := old.entry_id;
        if exists (
          select 1 from trades
          where entry_id = protected_entry_id and status = 'approved'
        ) then
          raise exception
            'Primary positions for entry % cannot change after an approved trade exists',
            protected_entry_id
            using errcode = '23514';
        end if;
      end if;

      if new.source = 'primary'
        and not (
          tg_op = 'UPDATE'
          and old.source = 'primary'
          and old.entry_id = new.entry_id
        ) then
        protected_entry_id := new.entry_id;
        if exists (
          select 1 from trades
          where entry_id = protected_entry_id and status = 'approved'
        ) then
          raise exception
            'Primary positions for entry % cannot change after an approved trade exists',
            protected_entry_id
            using errcode = '23514';
        end if;
      end if;

      return new;
    end
    $$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: app_schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_schema_migrations (
    version text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: auction_consortia; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auction_consortia (
    id integer NOT NULL,
    auction_id integer NOT NULL,
    display_name text NOT NULL,
    aliases jsonb DEFAULT '[]'::jsonb NOT NULL,
    bidder_id integer,
    active integer DEFAULT 1 NOT NULL
);


--
-- Name: auction_consortia_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.auction_consortia_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: auction_consortia_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.auction_consortia_id_seq OWNED BY public.auction_consortia.id;


--
-- Name: auction_consortium_owners; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auction_consortium_owners (
    id integer NOT NULL,
    auction_id integer NOT NULL,
    consortium_id integer NOT NULL,
    bidder_id integer NOT NULL,
    share numeric(5,4) NOT NULL,
    CONSTRAINT auction_consortium_owners_share_check CHECK (((share > (0)::numeric) AND (share <= (1)::numeric)))
);


--
-- Name: auction_consortium_owners_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.auction_consortium_owners_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: auction_consortium_owners_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.auction_consortium_owners_id_seq OWNED BY public.auction_consortium_owners.id;


--
-- Name: auction_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auction_events (
    id integer NOT NULL,
    auction_id integer NOT NULL,
    sequence integer NOT NULL,
    event_type text NOT NULL,
    idempotency_key text,
    nomination_id text,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: auction_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.auction_events_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: auction_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.auction_events_id_seq OWNED BY public.auction_events.id;


--
-- Name: auction_lots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auction_lots (
    id integer NOT NULL,
    auction_id integer NOT NULL,
    external_id text NOT NULL,
    display_name text NOT NULL,
    aliases jsonb DEFAULT '[]'::jsonb NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    entry_id integer NOT NULL,
    status text DEFAULT 'available'::text NOT NULL,
    nomination_id text,
    nomination_sequence integer,
    current_bid_cents integer,
    nominated_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT auction_lots_bid_check CHECK (((current_bid_cents IS NULL) OR (current_bid_cents >= 0))),
    CONSTRAINT auction_lots_status_check CHECK ((status = ANY (ARRAY['available'::text, 'bidding'::text, 'sold'::text])))
);


--
-- Name: auction_lots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.auction_lots_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: auction_lots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.auction_lots_id_seq OWNED BY public.auction_lots.id;


--
-- Name: auction_sale_allocations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auction_sale_allocations (
    id integer NOT NULL,
    sale_id integer NOT NULL,
    bidder_id integer NOT NULL,
    share numeric(9,6) NOT NULL,
    cents integer NOT NULL,
    consortium_id integer,
    CONSTRAINT auction_sale_allocations_cents CHECK ((cents > 0)),
    CONSTRAINT auction_sale_allocations_share CHECK (((share > (0)::numeric) AND (share <= (1)::numeric)))
);


--
-- Name: auction_sale_allocations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.auction_sale_allocations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: auction_sale_allocations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.auction_sale_allocations_id_seq OWNED BY public.auction_sale_allocations.id;


--
-- Name: auction_sales; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auction_sales (
    id integer NOT NULL,
    auction_id integer NOT NULL,
    lot_id integer NOT NULL,
    total_cents integer NOT NULL,
    source text DEFAULT 'manual'::text NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    corrected_at timestamp with time zone,
    CONSTRAINT auction_sales_positive CHECK ((total_cents > 0))
);


--
-- Name: auction_sales_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.auction_sales_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: auction_sales_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.auction_sales_id_seq OWNED BY public.auction_sales.id;


--
-- Name: auction_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auction_sessions (
    id integer NOT NULL,
    calcutta_id integer NOT NULL,
    status text DEFAULT 'setup'::text NOT NULL,
    current_lot_id integer,
    revision integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    CONSTRAINT auction_sessions_status_check CHECK ((status = ANY (ARRAY['setup'::text, 'live'::text, 'complete'::text])))
);


--
-- Name: auction_sessions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.auction_sessions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: auction_sessions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.auction_sessions_id_seq OWNED BY public.auction_sessions.id;


--
-- Name: bidders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bidders (
    id integer NOT NULL,
    name text NOT NULL
);


--
-- Name: bidders_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.bidders_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: bidders_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.bidders_id_seq OWNED BY public.bidders.id;


--
-- Name: calcutta_calendars; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calcutta_calendars (
    id integer NOT NULL,
    calcutta_id integer NOT NULL,
    format text NOT NULL,
    schedule_state text DEFAULT 'not_loaded'::text NOT NULL,
    schedule_absent_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT cal_cal_absence_ck CHECK (((schedule_state <> 'not_applicable'::text) OR (schedule_absent_reason IS NOT NULL))),
    CONSTRAINT cal_cal_format_ck CHECK ((format = ANY (ARRAY['nfl_single_elimination'::text, 'nba_seven_game'::text, 'mlb_series'::text, 'march_madness_64'::text]))),
    CONSTRAINT cal_cal_state_ck CHECK ((schedule_state = ANY (ARRAY['not_applicable'::text, 'not_loaded'::text, 'loaded'::text])))
);


--
-- Name: calcutta_calendars_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calcutta_calendars_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calcutta_calendars_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calcutta_calendars_id_seq OWNED BY public.calcutta_calendars.id;


--
-- Name: calcutta_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calcutta_entries (
    id integer NOT NULL,
    calcutta_id integer NOT NULL,
    team_id integer NOT NULL,
    metadata jsonb,
    realized_return numeric(10,4) DEFAULT '0'::numeric,
    realized_multiple numeric(10,7) DEFAULT '0'::numeric,
    net_return numeric(10,4) DEFAULT '0'::numeric,
    net_pct_return numeric(10,7) DEFAULT '0'::numeric,
    mark_to_market numeric(10,4) DEFAULT '0'::numeric
);


--
-- Name: calcutta_entries_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calcutta_entries_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calcutta_entries_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calcutta_entries_id_seq OWNED BY public.calcutta_entries.id;


--
-- Name: calcutta_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calcutta_rules (
    id integer NOT NULL,
    calcutta_id integer NOT NULL,
    rule_name text NOT NULL,
    rule_type text,
    value numeric(16,6),
    multiplier numeric(16,6),
    description text,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    calculation text,
    condition text,
    CONSTRAINT calcutta_rules_multiplier_non_negative CHECK (((multiplier IS NULL) OR (multiplier >= (0)::numeric))),
    CONSTRAINT calcutta_rules_rule_name_nonempty CHECK ((length(TRIM(BOTH FROM rule_name)) > 0)),
    CONSTRAINT calcutta_rules_rule_type_supported CHECK (((rule_type IS NULL) OR (rule_type = ANY (ARRAY['points'::text, 'fixed_pct'::text, 'shared_pool'::text]))))
);


--
-- Name: calcutta_rules_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calcutta_rules_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calcutta_rules_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calcutta_rules_id_seq OWNED BY public.calcutta_rules.id;


--
-- Name: calcuttas; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calcuttas (
    id integer NOT NULL,
    season_id integer NOT NULL,
    name text NOT NULL,
    year integer NOT NULL,
    sport text DEFAULT 'NFL'::text NOT NULL,
    is_canonical boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    as_of_date date,
    competition_format text DEFAULT 'NFL_REGULAR_SEASON'::text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL
);


--
-- Name: calcuttas_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calcuttas_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calcuttas_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calcuttas_id_seq OWNED BY public.calcuttas.id;


--
-- Name: calendar_contingent_games; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_contingent_games (
    id integer NOT NULL,
    game_id integer NOT NULL,
    prerequisite_slot_id integer NOT NULL,
    outcome text NOT NULL
);


--
-- Name: calendar_contingent_games_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calendar_contingent_games_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calendar_contingent_games_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calendar_contingent_games_id_seq OWNED BY public.calendar_contingent_games.id;


--
-- Name: calendar_games; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_games (
    id integer NOT NULL,
    slot_id integer NOT NULL,
    game_number integer NOT NULL,
    home_participant_id integer,
    away_participant_id integer,
    neutral_site boolean DEFAULT false NOT NULL,
    CONSTRAINT cal_gam_distinct_ck CHECK (((home_participant_id IS NULL) OR (away_participant_id IS NULL) OR (home_participant_id <> away_participant_id)))
);


--
-- Name: calendar_games_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calendar_games_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calendar_games_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calendar_games_id_seq OWNED BY public.calendar_games.id;


--
-- Name: calendar_participants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_participants (
    id integer NOT NULL,
    calendar_id integer NOT NULL,
    team_id integer NOT NULL,
    seed integer,
    designation text,
    CONSTRAINT cal_par_desig_ck CHECK (((designation IS NULL) OR (designation = ANY (ARRAY['home'::text, 'away'::text])))),
    CONSTRAINT cal_par_seed_ck CHECK (((seed IS NULL) OR (seed > 0)))
);


--
-- Name: calendar_participants_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calendar_participants_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calendar_participants_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calendar_participants_id_seq OWNED BY public.calendar_participants.id;


--
-- Name: calendar_pool_economics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_pool_economics (
    id integer NOT NULL,
    calendar_id integer NOT NULL,
    key text NOT NULL,
    value numeric(14,4) NOT NULL
);


--
-- Name: calendar_pool_economics_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calendar_pool_economics_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calendar_pool_economics_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calendar_pool_economics_id_seq OWNED BY public.calendar_pool_economics.id;


--
-- Name: calendar_projection_candidates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_projection_candidates (
    id integer NOT NULL,
    projection_id integer NOT NULL,
    participant_id integer NOT NULL,
    probability numeric(8,6) NOT NULL,
    exact_slot_clinched boolean DEFAULT false NOT NULL,
    CONSTRAINT cal_pcan_clinched_ck CHECK (((NOT exact_slot_clinched) OR (probability = (1)::numeric))),
    CONSTRAINT cal_pcan_prob_ck CHECK (((probability >= (0)::numeric) AND (probability <= (1)::numeric)))
);


--
-- Name: calendar_projection_candidates_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calendar_projection_candidates_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calendar_projection_candidates_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calendar_projection_candidates_id_seq OWNED BY public.calendar_projection_candidates.id;


--
-- Name: calendar_projection_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_projection_snapshots (
    id integer NOT NULL,
    slot_id integer NOT NULL,
    mtm_snapshot_id integer NOT NULL,
    status text NOT NULL,
    unavailable_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT cal_prj_status_ck CHECK ((status = ANY (ARRAY['available'::text, 'unavailable'::text]))),
    CONSTRAINT cal_prj_unavail_ck CHECK (((status <> 'unavailable'::text) OR (unavailable_reason IS NOT NULL)))
);


--
-- Name: calendar_projection_snapshots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calendar_projection_snapshots_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calendar_projection_snapshots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calendar_projection_snapshots_id_seq OWNED BY public.calendar_projection_snapshots.id;


--
-- Name: calendar_rounds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_rounds (
    id integer NOT NULL,
    calendar_id integer NOT NULL,
    sequence integer NOT NULL,
    name text NOT NULL,
    kind text NOT NULL,
    CONSTRAINT cal_rnd_seq_ck CHECK ((sequence > 0))
);


--
-- Name: calendar_rounds_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calendar_rounds_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calendar_rounds_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calendar_rounds_id_seq OWNED BY public.calendar_rounds.id;


--
-- Name: calendar_rubric_values; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_rubric_values (
    id integer NOT NULL,
    calendar_id integer NOT NULL,
    label text NOT NULL,
    points numeric(10,4) NOT NULL
);


--
-- Name: calendar_rubric_values_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calendar_rubric_values_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calendar_rubric_values_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calendar_rubric_values_id_seq OWNED BY public.calendar_rubric_values.id;


--
-- Name: calendar_series; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_series (
    id integer NOT NULL,
    slot_id integer NOT NULL,
    best_of integer NOT NULL,
    CONSTRAINT cal_ser_best_ck CHECK ((best_of = ANY (ARRAY[3, 5, 7])))
);


--
-- Name: calendar_series_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calendar_series_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calendar_series_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calendar_series_id_seq OWNED BY public.calendar_series.id;


--
-- Name: calendar_slot_candidates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_slot_candidates (
    id integer NOT NULL,
    slot_id integer NOT NULL,
    participant_id integer,
    source_slot_id integer,
    seed integer,
    designation text,
    CONSTRAINT cal_can_desig_ck CHECK (((designation IS NULL) OR (designation = ANY (ARRAY['home'::text, 'away'::text])))),
    CONSTRAINT cal_can_one_src_ck CHECK (((((participant_id IS NOT NULL))::integer + ((source_slot_id IS NOT NULL))::integer) = 1)),
    CONSTRAINT cal_can_seed_ck CHECK (((seed IS NULL) OR (seed > 0)))
);


--
-- Name: calendar_slot_candidates_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calendar_slot_candidates_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calendar_slot_candidates_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calendar_slot_candidates_id_seq OWNED BY public.calendar_slot_candidates.id;


--
-- Name: calendar_slots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_slots (
    id integer NOT NULL,
    round_id integer NOT NULL,
    slot_number integer NOT NULL,
    home_source_slot_id integer,
    away_source_slot_id integer,
    CONSTRAINT cal_slt_src_ck CHECK (((home_source_slot_id IS NULL) OR (away_source_slot_id IS NULL) OR (home_source_slot_id <> away_source_slot_id)))
);


--
-- Name: calendar_slots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.calendar_slots_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: calendar_slots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.calendar_slots_id_seq OWNED BY public.calendar_slots.id;


--
-- Name: competition_formats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.competition_formats (
    key text NOT NULL,
    sport text NOT NULL,
    structure text NOT NULL,
    definition jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT competition_formats_structure_check CHECK ((structure = ANY (ARRAY['league'::text, 'single_elim'::text, 'series_bracket'::text, 'group_knockout'::text])))
);


--
-- Name: consortia; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.consortia (
    id integer NOT NULL,
    name text NOT NULL
);


--
-- Name: consortia_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.consortia_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: consortia_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.consortia_id_seq OWNED BY public.consortia.id;


--
-- Name: consortium_memberships; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.consortium_memberships (
    id integer NOT NULL,
    bidder_id integer NOT NULL,
    consortium_id integer NOT NULL,
    from_date date NOT NULL,
    to_date date,
    CONSTRAINT consortium_memberships_date_order CHECK (((to_date IS NULL) OR (to_date > from_date)))
);


--
-- Name: consortium_memberships_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.consortium_memberships_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: consortium_memberships_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.consortium_memberships_id_seq OWNED BY public.consortium_memberships.id;


--
-- Name: event_market_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_market_snapshots (
    id integer NOT NULL,
    event_id integer NOT NULL,
    snapshot_at timestamp with time zone NOT NULL,
    source text NOT NULL,
    spread numeric(7,2),
    home_moneyline integer,
    away_moneyline integer,
    home_implied_probability numeric(8,6),
    away_implied_probability numeric(8,6),
    total numeric(7,2),
    source_data jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT event_market_snapshots_away_probability_bounds CHECK (((away_implied_probability IS NULL) OR ((away_implied_probability >= (0)::numeric) AND (away_implied_probability <= (1)::numeric)))),
    CONSTRAINT event_market_snapshots_home_probability_bounds CHECK (((home_implied_probability IS NULL) OR ((home_implied_probability >= (0)::numeric) AND (home_implied_probability <= (1)::numeric))))
);


--
-- Name: event_market_snapshots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.event_market_snapshots_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: event_market_snapshots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.event_market_snapshots_id_seq OWNED BY public.event_market_snapshots.id;


--
-- Name: event_projections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_projections (
    id integer NOT NULL,
    event_id integer NOT NULL,
    snapshot_at timestamp with time zone NOT NULL,
    model_name text NOT NULL,
    source text DEFAULT 'manual'::text NOT NULL,
    home_win_probability numeric(8,6),
    away_win_probability numeric(8,6),
    projected_home_score numeric(7,2),
    projected_away_score numeric(7,2),
    projected_point_differential numeric(7,2),
    source_data jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT event_projections_away_probability_bounds CHECK (((away_win_probability IS NULL) OR ((away_win_probability >= (0)::numeric) AND (away_win_probability <= (1)::numeric)))),
    CONSTRAINT event_projections_home_probability_bounds CHECK (((home_win_probability IS NULL) OR ((home_win_probability >= (0)::numeric) AND (home_win_probability <= (1)::numeric)))),
    CONSTRAINT event_projections_probability_pair CHECK ((((home_win_probability IS NULL) AND (away_win_probability IS NULL)) OR ((home_win_probability IS NOT NULL) AND (away_win_probability IS NOT NULL) AND (abs(((home_win_probability + away_win_probability) - (1)::numeric)) <= 0.000001))))
);


--
-- Name: event_projections_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.event_projections_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: event_projections_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.event_projections_id_seq OWNED BY public.event_projections.id;


--
-- Name: events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.events (
    id integer NOT NULL,
    season_id integer NOT NULL,
    source text DEFAULT 'manual'::text NOT NULL,
    source_event_id text NOT NULL,
    week integer NOT NULL,
    event_date date NOT NULL,
    kickoff_at timestamp with time zone,
    timezone text DEFAULT 'America/New_York'::text NOT NULL,
    away_team_id integer NOT NULL,
    home_team_id integer NOT NULL,
    venue text,
    network text,
    status text DEFAULT 'scheduled'::text NOT NULL,
    away_score integer,
    home_score integer,
    source_data jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    sport text DEFAULT 'NFL'::text NOT NULL,
    competition text DEFAULT 'NFL_REGULAR_SEASON'::text NOT NULL,
    CONSTRAINT events_distinct_teams CHECK ((home_team_id <> away_team_id)),
    CONSTRAINT events_week_non_negative CHECK ((week >= 0))
);


--
-- Name: events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.events_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.events_id_seq OWNED BY public.events.id;


--
-- Name: format_periods; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.format_periods (
    format_key text NOT NULL,
    key text NOT NULL,
    seq integer NOT NULL,
    label text NOT NULL,
    kind text DEFAULT 'regular'::text NOT NULL,
    weight numeric(10,4) DEFAULT '1'::numeric NOT NULL,
    is_scored boolean DEFAULT true NOT NULL,
    CONSTRAINT format_periods_kind_check CHECK ((kind = ANY (ARRAY['baseline'::text, 'regular'::text, 'group'::text, 'knockout'::text])))
);


--
-- Name: historical_calcutta_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.historical_calcutta_links (
    normalized_calcutta_id integer NOT NULL,
    legacy_calcutta_id integer NOT NULL,
    source_path text NOT NULL,
    source_hash text NOT NULL,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: historical_calcutta_rosters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.historical_calcutta_rosters (
    calcutta_id integer NOT NULL,
    owner_id integer,
    bidder_id integer,
    consortium_id integer,
    source_owner_label text NOT NULL,
    source_path text NOT NULL,
    source_hash text NOT NULL,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL,
    id integer NOT NULL
);


--
-- Name: historical_calcutta_rosters_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.historical_calcutta_rosters_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: historical_calcutta_rosters_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.historical_calcutta_rosters_id_seq OWNED BY public.historical_calcutta_rosters.id;


--
-- Name: import_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.import_runs (
    id integer NOT NULL,
    season_id integer NOT NULL,
    source text NOT NULL,
    source_hash text NOT NULL,
    imported_teams integer NOT NULL,
    imported_owners integer NOT NULL,
    requested_by text NOT NULL,
    request_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: import_runs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.import_runs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: import_runs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.import_runs_id_seq OWNED BY public.import_runs.id;


--
-- Name: listener_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.listener_sessions (
    id uuid NOT NULL,
    auction_id integer NOT NULL,
    token_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    last_seen_at timestamp with time zone,
    recording boolean DEFAULT false NOT NULL,
    pending integer DEFAULT 0 NOT NULL
);


--
-- Name: listener_tickets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.listener_tickets (
    hash text NOT NULL,
    auction_id integer NOT NULL,
    origin text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    redemption_id uuid,
    session_id uuid
);


--
-- Name: listener_transcript_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.listener_transcript_events (
    id integer NOT NULL,
    listener_session_id uuid NOT NULL,
    event_id text NOT NULL,
    local_session_id text NOT NULL,
    upload_id text NOT NULL,
    website_session_id uuid NOT NULL,
    received_at timestamp with time zone NOT NULL,
    event_type text NOT NULL,
    transcript text NOT NULL,
    participant text
);


--
-- Name: listener_transcript_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.listener_transcript_events ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.listener_transcript_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: mcp_oauth_authorization_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_oauth_authorization_codes (
    code_hash text NOT NULL,
    client_id text NOT NULL,
    redirect_uri text NOT NULL,
    code_challenge text NOT NULL,
    scope text DEFAULT 'mcp'::text NOT NULL,
    resource text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: mcp_oauth_clients; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_oauth_clients (
    client_id text NOT NULL,
    redirect_uris jsonb NOT NULL,
    client_name text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: mcp_oauth_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_oauth_tokens (
    token_hash text NOT NULL,
    token_type text NOT NULL,
    client_id text NOT NULL,
    scope text DEFAULT 'mcp'::text NOT NULL,
    resource text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT mcp_oauth_tokens_token_type_check CHECK ((token_type = ANY (ARRAY['access'::text, 'refresh'::text])))
);


--
-- Name: mtm_actuals_request; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mtm_actuals_request (
    pool_id integer NOT NULL,
    requested_revision text NOT NULL,
    completed_revision text,
    status text DEFAULT 'pending'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone,
    last_error text,
    requested_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT mtm_actuals_request_status_supported CHECK ((status = ANY (ARRAY['pending'::text, 'running'::text, 'completed'::text, 'failed'::text])))
);


--
-- Name: mtm_calibration_metric; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mtm_calibration_metric (
    id integer NOT NULL,
    snapshot_id integer NOT NULL,
    metric_key text NOT NULL,
    market_ticker text,
    target_probability numeric(8,6),
    simulated_probability numeric(8,6),
    weight numeric(12,6),
    residual numeric(10,7),
    tolerance numeric(10,7),
    sample_count integer,
    sample_share numeric(8,6),
    effective_sample_size numeric(12,4),
    quality_status text DEFAULT 'good'::text NOT NULL,
    sample_metadata jsonb,
    CONSTRAINT mtm_cal_metric_effective_size_non_negative CHECK (((effective_sample_size IS NULL) OR (effective_sample_size >= (0)::numeric))),
    CONSTRAINT mtm_cal_metric_quality_supported CHECK ((quality_status = ANY (ARRAY['good'::text, 'warning'::text, 'insufficient'::text]))),
    CONSTRAINT mtm_cal_metric_sample_count_non_negative CHECK (((sample_count IS NULL) OR (sample_count >= 0))),
    CONSTRAINT mtm_cal_metric_sample_share_range CHECK (((sample_share IS NULL) OR ((sample_share >= (0)::numeric) AND (sample_share <= (1)::numeric)))),
    CONSTRAINT mtm_cal_metric_simulated_probability_range CHECK (((simulated_probability IS NULL) OR ((simulated_probability >= (0)::numeric) AND (simulated_probability <= (1)::numeric)))),
    CONSTRAINT mtm_cal_metric_target_probability_range CHECK (((target_probability IS NULL) OR ((target_probability >= (0)::numeric) AND (target_probability <= (1)::numeric)))),
    CONSTRAINT mtm_cal_metric_tolerance_non_negative CHECK (((tolerance IS NULL) OR (tolerance >= (0)::numeric))),
    CONSTRAINT mtm_cal_metric_weight_non_negative CHECK (((weight IS NULL) OR (weight >= (0)::numeric)))
);


--
-- Name: mtm_calibration_metric_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.mtm_calibration_metric ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.mtm_calibration_metric_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: mtm_canonical_period_selection; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mtm_canonical_period_selection (
    id integer NOT NULL,
    pool_id integer NOT NULL,
    sport_period_id integer NOT NULL,
    snapshot_id integer NOT NULL,
    selected_at timestamp with time zone DEFAULT now() NOT NULL,
    selected_by text,
    selected_reason text,
    metadata jsonb
);


--
-- Name: mtm_canonical_period_selection_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.mtm_canonical_period_selection ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.mtm_canonical_period_selection_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: mtm_entry_valuation; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mtm_entry_valuation (
    snapshot_id integer NOT NULL,
    entry_id integer NOT NULL,
    expected_points numeric(10,2),
    expected_share numeric(9,6),
    expected_payout numeric(12,2),
    auction_price numeric(12,2),
    mtm_multiple numeric(12,3)
);


--
-- Name: mtm_game_conditional; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mtm_game_conditional (
    id integer NOT NULL,
    snapshot_id integer NOT NULL,
    event_id integer NOT NULL,
    entry_id integer NOT NULL,
    outcome text NOT NULL,
    probability numeric(8,6),
    gross_baseline numeric(14,4),
    gross_conditional numeric(14,4),
    gross_delta numeric(14,4),
    sample_count integer,
    sample_share numeric(8,6),
    effective_sample_size numeric(12,4),
    standard_error numeric(14,6),
    quality_status text DEFAULT 'good'::text NOT NULL,
    reconciliation_residual numeric(14,6),
    CONSTRAINT mtm_game_cond_effective_size_non_negative CHECK (((effective_sample_size IS NULL) OR (effective_sample_size >= (0)::numeric))),
    CONSTRAINT mtm_game_cond_gross_baseline_non_negative CHECK (((gross_baseline IS NULL) OR (gross_baseline >= (0)::numeric))),
    CONSTRAINT mtm_game_cond_gross_conditional_non_negative CHECK (((gross_conditional IS NULL) OR (gross_conditional >= (0)::numeric))),
    CONSTRAINT mtm_game_cond_outcome_supported CHECK ((outcome = ANY (ARRAY['home_win'::text, 'away_win'::text, 'tie'::text]))),
    CONSTRAINT mtm_game_cond_probability_range CHECK (((probability IS NULL) OR ((probability >= (0)::numeric) AND (probability <= (1)::numeric)))),
    CONSTRAINT mtm_game_cond_quality_supported CHECK ((quality_status = ANY (ARRAY['good'::text, 'warning'::text, 'insufficient'::text]))),
    CONSTRAINT mtm_game_cond_sample_count_non_negative CHECK (((sample_count IS NULL) OR (sample_count >= 0))),
    CONSTRAINT mtm_game_cond_sample_share_range CHECK (((sample_share IS NULL) OR ((sample_share >= (0)::numeric) AND (sample_share <= (1)::numeric)))),
    CONSTRAINT mtm_game_cond_standard_error_non_negative CHECK (((standard_error IS NULL) OR (standard_error >= (0)::numeric)))
);


--
-- Name: mtm_game_conditional_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.mtm_game_conditional ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.mtm_game_conditional_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: mtm_job_leases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mtm_job_leases (
    pool_id integer NOT NULL,
    owner_token text NOT NULL,
    run_id text NOT NULL,
    lease_until timestamp with time zone NOT NULL,
    heartbeat_at timestamp with time zone NOT NULL,
    started_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: mtm_job_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mtm_job_runs (
    run_id text NOT NULL,
    pool_id integer NOT NULL,
    owner_token text NOT NULL,
    status text NOT NULL,
    failure_kind text,
    error text,
    snapshot_id integer,
    started_at timestamp with time zone NOT NULL,
    heartbeat_at timestamp with time zone NOT NULL,
    lease_until timestamp with time zone NOT NULL,
    completed_at timestamp with time zone,
    CONSTRAINT mtm_job_runs_status_supported CHECK ((status = ANY (ARRAY['running'::text, 'completed'::text, 'failed'::text, 'abandoned'::text])))
);


--
-- Name: mtm_market_quote; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mtm_market_quote (
    snapshot_id integer NOT NULL,
    source text DEFAULT 'kalshi'::text NOT NULL,
    series text NOT NULL,
    market_ticker text NOT NULL,
    team text,
    strike numeric(6,2),
    yes_bid numeric(5,4),
    yes_ask numeric(5,4),
    volume integer,
    fetched_at timestamp with time zone NOT NULL,
    raw_quote jsonb,
    source_url text,
    observation_id text,
    provider text,
    contract text,
    settlement_predicate text,
    family text,
    event_id integer,
    source_observed_at timestamp with time zone,
    captured_at timestamp with time zone,
    normalized_yes_bid numeric(5,4),
    normalized_yes_ask numeric(5,4),
    depth jsonb,
    status text,
    outcome text,
    material_event jsonb,
    state_version text,
    quality_report jsonb,
    quality_policy_version text,
    accepted_lower numeric(5,4),
    accepted_upper numeric(5,4),
    trade_estimate numeric(5,4),
    trade_uncertainty numeric(5,4),
    fallback_identity text,
    fallback_age numeric(14,3),
    evidence_group jsonb,
    completeness_manifest jsonb,
    raw_metadata jsonb,
    last_price numeric(12,10),
    reference_price numeric(12,10),
    selection_method text,
    selection_reason jsonb,
    reference_accepted_at timestamp with time zone,
    reference_source_snapshot_id integer,
    reference_source_ticker text,
    reference_policy_version text,
    fetch_outcome text,
    CONSTRAINT mtm_market_quote_accepted_bounds CHECK (((accepted_lower IS NULL) OR (accepted_upper IS NULL) OR ((accepted_lower >= (0)::numeric) AND (accepted_upper <= (1)::numeric) AND (accepted_lower <= accepted_upper)))),
    CONSTRAINT mtm_market_quote_fallback_age_non_negative CHECK (((fallback_age IS NULL) OR (fallback_age >= (0)::numeric))),
    CONSTRAINT mtm_market_quote_fetch_outcome_supported CHECK (((fetch_outcome IS NULL) OR (fetch_outcome = ANY (ARRAY['fulfilled'::text, 'failed'::text, 'missing'::text, 'not_requested'::text])))),
    CONSTRAINT mtm_market_quote_last_price_bounds CHECK (((last_price IS NULL) OR ((last_price >= (0)::numeric) AND (last_price <= (1)::numeric)))),
    CONSTRAINT mtm_market_quote_normalized_ask_bounds CHECK (((normalized_yes_ask IS NULL) OR ((normalized_yes_ask >= (0)::numeric) AND (normalized_yes_ask <= (1)::numeric)))),
    CONSTRAINT mtm_market_quote_normalized_bid_ask_order CHECK (((normalized_yes_bid IS NULL) OR (normalized_yes_ask IS NULL) OR (normalized_yes_bid <= normalized_yes_ask))),
    CONSTRAINT mtm_market_quote_normalized_bid_bounds CHECK (((normalized_yes_bid IS NULL) OR ((normalized_yes_bid >= (0)::numeric) AND (normalized_yes_bid <= (1)::numeric)))),
    CONSTRAINT mtm_market_quote_outcome_supported CHECK (((outcome IS NULL) OR (outcome = ANY (ARRAY['yes'::text, 'no'::text, 'void'::text])))),
    CONSTRAINT mtm_market_quote_reference_price_bounds CHECK (((reference_price IS NULL) OR ((reference_price >= (0)::numeric) AND (reference_price <= (1)::numeric)))),
    CONSTRAINT mtm_market_quote_status_supported CHECK (((status IS NULL) OR (status = ANY (ARRAY['active'::text, 'settled'::text, 'suspended'::text, 'unknown'::text])))),
    CONSTRAINT mtm_market_quote_trade_estimate_bounds CHECK (((trade_estimate IS NULL) OR ((trade_estimate >= (0)::numeric) AND (trade_estimate <= (1)::numeric)))),
    CONSTRAINT mtm_market_quote_trade_uncertainty_non_negative CHECK (((trade_uncertainty IS NULL) OR (trade_uncertainty >= (0)::numeric))),
    CONSTRAINT mtm_market_quote_yes_ask_bounds CHECK (((yes_ask IS NULL) OR ((yes_ask >= (0)::numeric) AND (yes_ask <= (1)::numeric)))),
    CONSTRAINT mtm_market_quote_yes_bid_bounds CHECK (((yes_bid IS NULL) OR ((yes_bid >= (0)::numeric) AND (yes_bid <= (1)::numeric))))
);


--
-- Name: mtm_snapshot; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mtm_snapshot (
    id integer NOT NULL,
    pool_id integer NOT NULL,
    as_of timestamp with time zone NOT NULL,
    as_of_hour timestamp with time zone NOT NULL,
    trigger text NOT NULL,
    status text NOT NULL,
    method_version text NOT NULL,
    error text,
    diagnostics jsonb,
    state_json jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    input_provenance jsonb,
    path_count integer,
    random_seed integer,
    input_hash text,
    market_anchor timestamp with time zone,
    actual_anchor timestamp with time zone,
    calibration_status text,
    run_kind text,
    CONSTRAINT mtm_snapshot_calibration_status_supported CHECK (((calibration_status IS NULL) OR (calibration_status = ANY (ARRAY['good'::text, 'warning'::text, 'insufficient'::text, 'not_run'::text])))),
    CONSTRAINT mtm_snapshot_path_count_non_negative CHECK (((path_count IS NULL) OR (path_count >= 0))),
    CONSTRAINT mtm_snapshot_random_seed_non_negative CHECK (((random_seed IS NULL) OR (random_seed >= 0))),
    CONSTRAINT mtm_snapshot_run_kind_supported CHECK (((run_kind IS NULL) OR (run_kind = ANY (ARRAY['week_0'::text, 'scheduled'::text, 'manual'::text, 'postgame'::text, 'backfill'::text])))),
    CONSTRAINT mtm_snapshot_status_supported CHECK ((status = ANY (ARRAY['ok'::text, 'failed'::text]))),
    CONSTRAINT mtm_snapshot_trigger_supported CHECK ((trigger = ANY (ARRAY['scheduled'::text, 'manual'::text])))
);


--
-- Name: mtm_snapshot_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.mtm_snapshot_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: mtm_snapshot_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.mtm_snapshot_id_seq OWNED BY public.mtm_snapshot.id;


--
-- Name: mtm_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mtm_snapshots (
    id integer NOT NULL,
    team_id integer NOT NULL,
    season_id integer NOT NULL,
    week_num integer,
    snapshot_date date NOT NULL,
    mtm_value numeric(10,4) DEFAULT '0'::numeric NOT NULL,
    snapshot_key text,
    source text DEFAULT 'manual'::text NOT NULL,
    captured_at timestamp with time zone,
    market_status text,
    banked_points numeric(12,6),
    season_equity_points numeric(12,6),
    bonus_equity_points numeric(12,6),
    total_points numeric(12,6),
    normalized_share numeric(14,12),
    market_data jsonb,
    entry_id integer NOT NULL,
    CONSTRAINT mtm_snapshots_value_non_negative CHECK ((mtm_value >= (0)::numeric))
);


--
-- Name: mtm_snapshots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.mtm_snapshots_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: mtm_snapshots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.mtm_snapshots_id_seq OWNED BY public.mtm_snapshots.id;


--
-- Name: mtm_team_projection; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mtm_team_projection (
    snapshot_id integer NOT NULL,
    team text NOT NULL,
    e_wins_total numeric(6,3),
    e_remaining_wins numeric(6,3),
    p_berth numeric(5,4),
    p_divisional numeric(5,4),
    p_conf numeric(5,4),
    p_sb_berth numeric(5,4),
    p_sb_win numeric(5,4),
    e_remaining_raw_diff numeric(8,2),
    e_remaining_marquee_addon numeric(8,2),
    rating numeric(12,3)
);


--
-- Name: mtm_valuation_game; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mtm_valuation_game (
    id integer NOT NULL,
    version_id integer NOT NULL,
    event_id integer NOT NULL,
    week integer NOT NULL,
    home_team_id integer NOT NULL,
    away_team_id integer NOT NULL,
    home_score integer,
    away_score integer,
    outcome text,
    linkage_status text DEFAULT 'incorporated'::text NOT NULL,
    is_provisional boolean DEFAULT false NOT NULL,
    CONSTRAINT mtm_val_game_distinct_teams CHECK ((home_team_id <> away_team_id)),
    CONSTRAINT mtm_val_game_incorporated_result_complete CHECK (((linkage_status = 'pending'::text) OR ((home_score IS NOT NULL) AND (away_score IS NOT NULL) AND (outcome IS NOT NULL)))),
    CONSTRAINT mtm_val_game_outcome_supported CHECK (((outcome IS NULL) OR (outcome = ANY (ARRAY['home_win'::text, 'away_win'::text, 'tie'::text])))),
    CONSTRAINT mtm_val_game_provisional_incorporated CHECK (((NOT is_provisional) OR (linkage_status = 'incorporated'::text))),
    CONSTRAINT mtm_val_game_scores_pair CHECK ((((home_score IS NULL) AND (away_score IS NULL)) OR ((home_score IS NOT NULL) AND (away_score IS NOT NULL)))),
    CONSTRAINT mtm_val_game_status_supported CHECK ((linkage_status = ANY (ARRAY['incorporated'::text, 'pending'::text])))
);


--
-- Name: mtm_valuation_game_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.mtm_valuation_game ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.mtm_valuation_game_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: mtm_valuation_version; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mtm_valuation_version (
    id integer NOT NULL,
    pool_id integer NOT NULL,
    source_snapshot_id integer NOT NULL,
    actuals_state_hash text NOT NULL,
    actuals_as_of timestamp with time zone NOT NULL,
    mtm_as_of timestamp with time zone NOT NULL,
    mark_type text NOT NULL,
    status text DEFAULT 'candidate'::text NOT NULL,
    stale_reason text,
    provisional_event_id integer,
    provisional_outcome text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT mtm_val_version_mark_type_supported CHECK ((mark_type = ANY (ARRAY['official'::text, 'provisional'::text, 'pending_recalculation'::text]))),
    CONSTRAINT mtm_val_version_provisional_outcome_supported CHECK (((provisional_outcome IS NULL) OR (provisional_outcome = ANY (ARRAY['home_win'::text, 'away_win'::text, 'tie'::text])))),
    CONSTRAINT mtm_val_version_provisional_pair CHECK ((((provisional_event_id IS NULL) AND (provisional_outcome IS NULL)) OR ((provisional_event_id IS NOT NULL) AND (provisional_outcome IS NOT NULL)))),
    CONSTRAINT mtm_val_version_status_supported CHECK ((status = ANY (ARRAY['candidate'::text, 'current'::text, 'superseded'::text])))
);


--
-- Name: mtm_valuation_version_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.mtm_valuation_version ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.mtm_valuation_version_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: nfl_games; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.nfl_games (
    id integer NOT NULL,
    season_id integer NOT NULL,
    source text DEFAULT 'manual'::text NOT NULL,
    source_game_id text NOT NULL,
    period_sequence integer NOT NULL,
    round text DEFAULT 'regular'::text NOT NULL,
    home_team_id integer NOT NULL,
    away_team_id integer NOT NULL,
    home_score integer NOT NULL,
    away_score integer NOT NULL,
    actual_kickoff_at timestamp with time zone NOT NULL,
    is_marquee boolean DEFAULT false NOT NULL,
    marquee_multiplier integer DEFAULT 1 NOT NULL,
    status text DEFAULT 'final'::text NOT NULL,
    source_data jsonb,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    source_url text,
    source_fetched_at timestamp with time zone
);


--
-- Name: nfl_games_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.nfl_games_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: nfl_games_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.nfl_games_id_seq OWNED BY public.nfl_games.id;


--
-- Name: normalized_calcutta_owners; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.normalized_calcutta_owners (
    calcutta_id integer NOT NULL,
    owner_id integer NOT NULL,
    label text NOT NULL
);


--
-- Name: normalized_calcuttas; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.normalized_calcuttas (
    id integer NOT NULL,
    edition_number integer NOT NULL,
    name text NOT NULL,
    sport text NOT NULL,
    format_key text NOT NULL,
    season_year integer NOT NULL,
    pot_size numeric(14,2),
    as_of_date date,
    normalization jsonb NOT NULL,
    status text DEFAULT 'complete'::text NOT NULL
);


--
-- Name: normalized_calcuttas_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.normalized_calcuttas_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: normalized_calcuttas_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.normalized_calcuttas_id_seq OWNED BY public.normalized_calcuttas.id;


--
-- Name: normalized_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.normalized_entries (
    id integer NOT NULL,
    calcutta_id integer NOT NULL,
    label text NOT NULL,
    lot_order integer,
    price numeric(14,2) NOT NULL,
    kind text DEFAULT 'single'::text NOT NULL,
    attributes jsonb,
    CONSTRAINT normalized_entries_kind_check CHECK ((kind = ANY (ARRAY['single'::text, 'bundle'::text, 'placeholder'::text])))
);


--
-- Name: normalized_entries_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.normalized_entries_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: normalized_entries_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.normalized_entries_id_seq OWNED BY public.normalized_entries.id;


--
-- Name: normalized_entry_teams; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.normalized_entry_teams (
    entry_id integer NOT NULL,
    team_id integer NOT NULL,
    seed integer,
    resolved boolean DEFAULT true NOT NULL
);


--
-- Name: normalized_expected_entry_results; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.normalized_expected_entry_results (
    entry_id integer NOT NULL,
    points numeric(14,4),
    realized_return numeric(14,2)
);


--
-- Name: normalized_expected_owner_results; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.normalized_expected_owner_results (
    calcutta_id integer NOT NULL,
    owner_id integer NOT NULL,
    cost numeric(14,2),
    realized numeric(14,2)
);


--
-- Name: normalized_import_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.normalized_import_runs (
    id integer NOT NULL,
    edition_number integer NOT NULL,
    source text NOT NULL,
    source_hash text NOT NULL,
    imported_teams integer NOT NULL,
    imported_owners integer NOT NULL,
    requested_by text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: normalized_import_runs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.normalized_import_runs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: normalized_import_runs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.normalized_import_runs_id_seq OWNED BY public.normalized_import_runs.id;


--
-- Name: normalized_owners; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.normalized_owners (
    id integer NOT NULL,
    display_name text NOT NULL,
    email text
);


--
-- Name: normalized_owners_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.normalized_owners_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: normalized_owners_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.normalized_owners_id_seq OWNED BY public.normalized_owners.id;


--
-- Name: normalized_positions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.normalized_positions (
    id integer NOT NULL,
    entry_id integer NOT NULL,
    owner_id integer NOT NULL,
    share numeric(9,6) NOT NULL,
    source text DEFAULT 'primary'::text NOT NULL,
    trade_id integer,
    CONSTRAINT normalized_positions_source_check CHECK ((source = ANY (ARRAY['primary'::text, 'trade'::text])))
);


--
-- Name: normalized_positions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.normalized_positions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: normalized_positions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.normalized_positions_id_seq OWNED BY public.normalized_positions.id;


--
-- Name: normalized_scoring_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.normalized_scoring_events (
    id integer NOT NULL,
    entry_id integer NOT NULL,
    period_key text,
    metric text NOT NULL,
    units numeric(12,4) NOT NULL,
    source text DEFAULT 'sheet'::text NOT NULL
);


--
-- Name: normalized_scoring_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.normalized_scoring_events_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: normalized_scoring_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.normalized_scoring_events_id_seq OWNED BY public.normalized_scoring_events.id;


--
-- Name: normalized_scoring_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.normalized_scoring_rules (
    id integer NOT NULL,
    calcutta_id integer NOT NULL,
    kind text NOT NULL,
    metric text,
    period_key text,
    rate numeric(14,8) NOT NULL,
    group_attr text,
    fallback text[],
    note text,
    CONSTRAINT normalized_scoring_rules_kind_check CHECK ((kind = ANY (ARRAY['per_unit'::text, 'direct_share'::text, 'group_rank_bonus'::text, 'split_pool'::text])))
);


--
-- Name: normalized_scoring_rules_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.normalized_scoring_rules_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: normalized_scoring_rules_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.normalized_scoring_rules_id_seq OWNED BY public.normalized_scoring_rules.id;


--
-- Name: normalized_teams; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.normalized_teams (
    id integer NOT NULL,
    sport text NOT NULL,
    name text NOT NULL
);


--
-- Name: normalized_teams_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.normalized_teams_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: normalized_teams_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.normalized_teams_id_seq OWNED BY public.normalized_teams.id;


--
-- Name: normalized_trades; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.normalized_trades (
    id integer NOT NULL,
    calcutta_id integer NOT NULL,
    sheet_ref text,
    trade_date date,
    detail text,
    scope text DEFAULT 'entry'::text NOT NULL,
    entry_id integer,
    from_owner_id integer,
    to_owner_id integer,
    pct numeric(9,6),
    cash numeric(14,6),
    status text DEFAULT 'approved'::text NOT NULL,
    reference_owner_id integer,
    factor numeric(9,4),
    basis text,
    source_data jsonb NOT NULL,
    CONSTRAINT normalized_trades_basis_check CHECK (((basis IS NULL) OR (basis = ANY (ARRAY['lion_king'::text, 'net'::text])))),
    CONSTRAINT normalized_trades_scope_check CHECK ((scope = ANY (ARRAY['entry'::text, 'book'::text, 'synthetic_book'::text, 'sidebet'::text, 'cash'::text]))),
    CONSTRAINT normalized_trades_scope_shape CHECK ((((scope = 'entry'::text) AND (entry_id IS NOT NULL) AND (basis IS NULL)) OR ((scope = ANY (ARRAY['book'::text, 'synthetic_book'::text])) AND (basis IS NOT NULL)) OR ((scope = ANY (ARRAY['sidebet'::text, 'cash'::text])) AND (basis IS NULL) AND (factor IS NULL))))
);


--
-- Name: normalized_trades_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.normalized_trades_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: normalized_trades_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.normalized_trades_id_seq OWNED BY public.normalized_trades.id;


--
-- Name: ownership_adjustments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ownership_adjustments (
    id integer NOT NULL,
    season_id integer NOT NULL,
    team_id integer NOT NULL,
    source text NOT NULL,
    note text,
    owners jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: ownership_adjustments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ownership_adjustments_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ownership_adjustments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ownership_adjustments_id_seq OWNED BY public.ownership_adjustments.id;


--
-- Name: payout_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.payout_rules (
    id integer NOT NULL,
    calcutta_id integer NOT NULL,
    metric text NOT NULL,
    dollars_per_unit numeric(12,4),
    playoff_multiplier numeric(8,4),
    CONSTRAINT payout_rules_metric_supported CHECK ((metric ~ '^[a-z][a-z0-9_]*$'::text)),
    CONSTRAINT payout_rules_multiplier_non_negative CHECK (((playoff_multiplier IS NULL) OR (playoff_multiplier >= (0)::numeric)))
);


--
-- Name: payout_rules_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.payout_rules_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: payout_rules_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.payout_rules_id_seq OWNED BY public.payout_rules.id;


--
-- Name: positions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.positions (
    id integer NOT NULL,
    entry_id integer NOT NULL,
    bidder_id integer NOT NULL,
    ownership_share numeric(9,6) NOT NULL,
    source text NOT NULL,
    cost_basis numeric(12,2) DEFAULT '0'::numeric NOT NULL,
    trade_id integer,
    CONSTRAINT positions_primary_positive CHECK (((source <> 'primary'::text) OR (ownership_share > (0)::numeric))),
    CONSTRAINT positions_source_values CHECK ((source = ANY (ARRAY['primary'::text, 'trade'::text])))
);


--
-- Name: positions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.positions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: positions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.positions_id_seq OWNED BY public.positions.id;


--
-- Name: provider_team_identities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_team_identities (
    id integer NOT NULL,
    sport text NOT NULL,
    competition text NOT NULL,
    provider text NOT NULL,
    provider_team_id text NOT NULL,
    team_id integer NOT NULL,
    canonical_name text NOT NULL,
    aliases jsonb DEFAULT '[]'::jsonb NOT NULL
);


--
-- Name: provider_team_identities_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.provider_team_identities_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: provider_team_identities_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.provider_team_identities_id_seq OWNED BY public.provider_team_identities.id;


--
-- Name: refresh_job_states; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.refresh_job_states (
    id integer NOT NULL,
    season_id integer NOT NULL,
    job text NOT NULL,
    schedule_cache jsonb,
    schedule_fetched_at timestamp with time zone,
    last_succeeded_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_game_status_signature text,
    sport text DEFAULT 'NFL'::text NOT NULL,
    competition text DEFAULT 'NFL_REGULAR_SEASON'::text NOT NULL,
    last_attempted_at timestamp with time zone,
    last_failed_at timestamp with time zone,
    last_error text,
    last_result jsonb
);


--
-- Name: refresh_job_states_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.refresh_job_states_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: refresh_job_states_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.refresh_job_states_id_seq OWNED BY public.refresh_job_states.id;


--
-- Name: seasons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.seasons (
    id integer NOT NULL,
    year integer NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    is_complete boolean DEFAULT false NOT NULL,
    label text NOT NULL
);


--
-- Name: seasons_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.seasons_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: seasons_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.seasons_id_seq OWNED BY public.seasons.id;


--
-- Name: snapshot_metrics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.snapshot_metrics (
    id integer NOT NULL,
    entry_id integer,
    period_id integer NOT NULL,
    basis text NOT NULL,
    metric text NOT NULL,
    value numeric(16,6) NOT NULL,
    source text DEFAULT 'manual'::text NOT NULL,
    source_data jsonb,
    snapshot_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    calcutta_id integer NOT NULL,
    CONSTRAINT snapshot_metrics_basis_supported CHECK ((basis = ANY (ARRAY['realized'::text, 'mtm'::text]))),
    CONSTRAINT snapshot_metrics_metric_supported CHECK ((metric ~ '^[a-z][a-z0-9_]*$'::text))
);


--
-- Name: snapshot_metrics_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.snapshot_metrics_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: snapshot_metrics_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.snapshot_metrics_id_seq OWNED BY public.snapshot_metrics.id;


--
-- Name: sport_periods; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sport_periods (
    id integer NOT NULL,
    sport text NOT NULL,
    sequence integer NOT NULL,
    label text NOT NULL,
    is_playoff boolean DEFAULT false NOT NULL,
    competition text NOT NULL,
    CONSTRAINT sport_periods_competition_nonempty CHECK ((length(TRIM(BOTH FROM competition)) > 0)),
    CONSTRAINT sport_periods_sequence_non_negative CHECK ((sequence >= 0)),
    CONSTRAINT sport_periods_sport_nonempty CHECK ((length(TRIM(BOTH FROM sport)) > 0))
);


--
-- Name: sport_periods_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.sport_periods_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: sport_periods_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.sport_periods_id_seq OWNED BY public.sport_periods.id;


--
-- Name: team_bidders; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.team_bidders AS
 SELECT ce.team_id,
    p.bidder_id,
    c.season_id,
    p.ownership_share
   FROM ((public.positions p
     JOIN public.calcutta_entries ce ON ((ce.id = p.entry_id)))
     JOIN public.calcuttas c ON ((c.id = ce.calcutta_id)))
  WHERE (p.source = 'primary'::text);


--
-- Name: team_period_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_period_snapshots (
    id integer NOT NULL,
    entry_id integer NOT NULL,
    period_id integer NOT NULL,
    basis text NOT NULL,
    wins numeric(8,4) DEFAULT '0'::numeric NOT NULL,
    losses numeric(8,4) DEFAULT '0'::numeric NOT NULL,
    ties numeric(8,4) DEFAULT '0'::numeric NOT NULL,
    pt_diff numeric(10,4) DEFAULT '0'::numeric NOT NULL,
    playoff_berth numeric(8,6) DEFAULT '0'::numeric NOT NULL,
    div_round numeric(8,6) DEFAULT '0'::numeric NOT NULL,
    conf_round numeric(8,6) DEFAULT '0'::numeric NOT NULL,
    sb_berth numeric(8,6) DEFAULT '0'::numeric NOT NULL,
    win_super_bowl numeric(8,6) DEFAULT '0'::numeric NOT NULL,
    playoff_status text DEFAULT 'unknown'::text NOT NULL,
    captured_at timestamp with time zone DEFAULT now() NOT NULL,
    ordinary_wins numeric(8,4) DEFAULT '0'::numeric NOT NULL,
    marquee_wins numeric(8,4) DEFAULT '0'::numeric NOT NULL,
    ordinary_ties numeric(8,4) DEFAULT '0'::numeric NOT NULL,
    marquee_ties numeric(8,4) DEFAULT '0'::numeric NOT NULL,
    ordinary_pt_diff numeric(10,4) DEFAULT '0'::numeric NOT NULL,
    marquee_pt_diff numeric(10,4) DEFAULT '0'::numeric NOT NULL,
    CONSTRAINT team_period_snapshots_basis_supported CHECK ((basis = ANY (ARRAY['realized'::text, 'mtm'::text]))),
    CONSTRAINT team_period_snapshots_losses_non_negative CHECK ((losses >= (0)::numeric)),
    CONSTRAINT team_period_snapshots_playoff_bounds CHECK (((playoff_berth >= (0)::numeric) AND (playoff_berth <= (1)::numeric) AND (div_round >= (0)::numeric) AND (div_round <= (1)::numeric) AND (conf_round >= (0)::numeric) AND (conf_round <= (1)::numeric) AND (sb_berth >= (0)::numeric) AND (sb_berth <= (1)::numeric) AND (win_super_bowl >= (0)::numeric) AND (win_super_bowl <= (1)::numeric))),
    CONSTRAINT team_period_snapshots_playoff_status_supported CHECK ((playoff_status = ANY (ARRAY['unknown'::text, 'alive'::text, 'clinched'::text, 'eliminated'::text]))),
    CONSTRAINT team_period_snapshots_ties_non_negative CHECK ((ties >= (0)::numeric)),
    CONSTRAINT team_period_snapshots_wins_non_negative CHECK ((wins >= (0)::numeric))
);


--
-- Name: team_period_snapshots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.team_period_snapshots_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: team_period_snapshots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.team_period_snapshots_id_seq OWNED BY public.team_period_snapshots.id;


--
-- Name: team_results; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_results (
    id integer NOT NULL,
    team_id integer NOT NULL,
    season_id integer NOT NULL,
    wins numeric(4,1) DEFAULT '0'::numeric NOT NULL,
    pt_diff integer DEFAULT 0 NOT NULL,
    starting_points numeric(8,4) DEFAULT '150'::numeric NOT NULL,
    draft_order integer,
    playoff_berth boolean DEFAULT false NOT NULL,
    div_round boolean DEFAULT false NOT NULL,
    conf_round boolean DEFAULT false NOT NULL,
    sb_berth boolean DEFAULT false NOT NULL,
    win_super_bowl boolean DEFAULT false NOT NULL,
    realized_return numeric(10,4) DEFAULT '0'::numeric NOT NULL,
    realized_multiple numeric(10,7) DEFAULT '0'::numeric NOT NULL,
    net_return numeric(10,4) DEFAULT '0'::numeric NOT NULL,
    net_pct_return numeric(10,7) DEFAULT '0'::numeric NOT NULL,
    mark_to_market numeric(10,4) DEFAULT '0'::numeric NOT NULL,
    seed integer,
    losses integer DEFAULT 0 NOT NULL,
    ties integer DEFAULT 0 NOT NULL,
    playoff_status text DEFAULT 'unknown'::text NOT NULL,
    CONSTRAINT team_results_losses_nonneg CHECK ((losses >= 0)),
    CONSTRAINT team_results_playoff_status_values CHECK ((playoff_status = ANY (ARRAY['unknown'::text, 'alive'::text, 'clinched'::text, 'eliminated'::text]))),
    CONSTRAINT team_results_seed_range CHECK (((seed IS NULL) OR ((seed >= 1) AND (seed <= 7)))),
    CONSTRAINT team_results_ties_nonneg CHECK ((ties >= 0)),
    CONSTRAINT team_results_wins_nonneg CHECK ((wins >= (0)::numeric))
);


--
-- Name: team_results_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.team_results_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: team_results_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.team_results_id_seq OWNED BY public.team_results.id;


--
-- Name: team_season_auctions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_season_auctions (
    team_id integer NOT NULL,
    season_id integer NOT NULL,
    bid_amount numeric(10,2) DEFAULT '0'::numeric NOT NULL,
    CONSTRAINT team_season_auctions_bid_nonneg CHECK ((bid_amount >= (0)::numeric))
);


--
-- Name: teams; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.teams (
    id integer NOT NULL,
    name text NOT NULL,
    conference text NOT NULL,
    division text NOT NULL,
    sport text DEFAULT 'NFL'::text NOT NULL
);


--
-- Name: teams_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.teams_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: teams_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.teams_id_seq OWNED BY public.teams.id;


--
-- Name: trades; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trades (
    id integer NOT NULL,
    season_id integer NOT NULL,
    team_id integer NOT NULL,
    from_bidder_id integer NOT NULL,
    to_bidder_id integer NOT NULL,
    price numeric(10,2) DEFAULT '0'::numeric NOT NULL,
    trade_date date NOT NULL,
    notes text,
    percentage numeric(5,2) DEFAULT '100'::numeric NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    decision_at timestamp with time zone,
    decision_source text,
    voided_at timestamp with time zone,
    voided_source text,
    void_reason text,
    entry_id integer NOT NULL,
    CONSTRAINT trades_percentage_range CHECK (((percentage >= (1)::numeric) AND (percentage <= (100)::numeric))),
    CONSTRAINT trades_price_nonneg CHECK ((price >= (0)::numeric)),
    CONSTRAINT trades_seller_ne_buyer CHECK ((from_bidder_id <> to_bidder_id)),
    CONSTRAINT trades_status_values CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'voided'::text])))
);


--
-- Name: trades_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.trades_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: trades_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.trades_id_seq OWNED BY public.trades.id;


--
-- Name: v_tracking; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_tracking AS
 SELECT s.entry_id,
        CASE
            WHEN (s.metric = 'banked_points'::text) THEN 2147483647
            ELSE p.seq
        END AS seq,
        CASE
            WHEN ((s.metric = 'advance'::text) AND (s.period_key = 'R32'::text)) THEN 'Advanced to Round of 32'::text
            WHEN ((s.metric = 'advance'::text) AND (s.period_key = 'S16'::text)) THEN 'Advanced to Sweet 16'::text
            WHEN ((s.metric = 'advance'::text) AND (s.period_key = 'E8'::text)) THEN 'Advanced to Elite 8'::text
            WHEN ((s.metric = 'advance'::text) AND (s.period_key = 'F4'::text)) THEN 'Advanced to Final Four'::text
            WHEN ((s.metric = 'advance'::text) AND (s.period_key = ANY (ARRAY['CHAMP'::text, 'NCG'::text]))) THEN 'Reached the Championship'::text
            WHEN ((s.metric = 'advance'::text) AND (s.period_key = 'TITLE'::text)) THEN 'Won the Championship'::text
            WHEN (s.metric ~~ 'upset_%plus'::text) THEN ((('Upset by '::text || replace(replace(s.metric, 'upset_'::text, ''::text), 'plus'::text, ''::text)) || '+ seeds x'::text) || TRIM(BOTH FROM to_char(s.units, 'FM999990'::text)))
            WHEN ((s.metric = 'win'::text) AND (s.period_key = 'GROUP'::text)) THEN (('Group stage: '::text || TRIM(BOTH FROM to_char(s.units, 'FM999990'::text))) || ' win(s)'::text)
            WHEN ((s.metric = 'tie'::text) AND (s.period_key = 'GROUP'::text)) THEN (('Group stage: '::text || TRIM(BOTH FROM to_char(s.units, 'FM999990'::text))) || ' draw(s)'::text)
            WHEN ((s.metric = 'loss'::text) AND (s.period_key = 'GROUP'::text)) THEN (('Group stage: '::text || TRIM(BOTH FROM to_char(s.units, 'FM999990'::text))) || ' loss(es)'::text)
            WHEN (s.metric = 'top_table'::text) THEN 'Won its group'::text
            WHEN (s.metric = 'knockouts'::text) THEN 'Advanced to the knockout round'::text
            WHEN ((s.metric = 'win'::text) AND (s.period_key IS NOT NULL) AND (s.period_key <> 'GROUP'::text)) THEN ('Won in the '::text || COALESCE(p.label, s.period_key))
            WHEN (s.metric = 'shootout_loss'::text) THEN ('Lost on penalties in the '::text || COALESCE(p.label, s.period_key))
            WHEN (s.metric = 'game_win'::text) THEN (((COALESCE(p.label, s.period_key) || ': '::text) || TRIM(BOTH FROM to_char(s.units, 'FM999990'::text))) || ' game(s) won'::text)
            WHEN (s.metric = 'sweep'::text) THEN ('Swept a series x'::text || TRIM(BOTH FROM to_char(s.units, 'FM999990'::text)))
            WHEN (s.metric = 'upset_series_win'::text) THEN ('Won a series as the lower seed x'::text || TRIM(BOTH FROM to_char(s.units, 'FM999990'::text)))
            WHEN (s.metric = 'banked_points'::text) THEN 'Banked opening points'::text
            WHEN (s.metric = 'reg_season_win'::text) THEN (TRIM(BOTH FROM to_char(s.units, 'FM999990'::text)) || ' regular-season win(s)'::text)
            WHEN (s.metric = 'tie'::text) THEN (TRIM(BOTH FROM to_char(s.units, 'FM999990'::text)) || ' tie(s)'::text)
            WHEN (s.metric = ANY (ARRAY['adj_point_differential'::text, 'pt_diff'::text])) THEN ('Point differential '::text || TRIM(BOTH FROM to_char(s.units, 'SFM999990'::text)))
            WHEN (s.metric = 'pt_diff_rank_bonus'::text) THEN 'Point-differential rank bonus'::text
            WHEN (s.metric = 'win_20plus'::text) THEN (TRIM(BOTH FROM to_char(s.units, 'FM999990'::text)) || ' win(s) by 20+'::text)
            WHEN (s.metric = 'weekly_big_winner'::text) THEN ('Weekly big winner x'::text || TRIM(BOTH FROM to_char(s.units, 'FM999990'::text)))
            WHEN (s.metric = 'reg_season_big_win'::text) THEN 'Regular-season big win'::text
            WHEN (s.metric = 'playoff_berth'::text) THEN 'Made the playoffs'::text
            WHEN (s.metric = 'div_round'::text) THEN 'Reached the divisional round'::text
            WHEN (s.metric = 'conf_round'::text) THEN 'Reached the conference championship'::text
            WHEN (s.metric = 'sb_berth'::text) THEN 'Reached the Super Bowl'::text
            WHEN (s.metric = 'win_super_bowl'::text) THEN 'Won the Super Bowl'::text
            ELSE ((s.metric || ' x'::text) || TRIM(BOTH FROM to_char(s.units, 'FM999990.99'::text)))
        END AS phrase
   FROM (((public.normalized_scoring_events s
     JOIN public.normalized_entries e ON ((e.id = s.entry_id)))
     JOIN public.normalized_calcuttas c ON ((c.id = e.calcutta_id)))
     LEFT JOIN public.format_periods p ON (((p.format_key = c.format_key) AND (p.key = s.period_key))));


--
-- Name: v_entry_results; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_entry_results AS
 SELECT c.edition_number AS ed,
    c.name AS calcutta,
    c.sport,
    e.label AS lot,
    e.kind,
    (e.attributes ->> 'seed'::text) AS seed,
    COALESCE((e.attributes ->> 'region'::text), (e.attributes ->> 'group'::text), (e.attributes ->> 'division'::text)) AS "grouping",
    e.price,
    ( SELECT string_agg((((o.display_name || ' '::text) || TRIM(BOTH FROM to_char((p.share * (100)::numeric), 'FM999990.0'::text))) || '%'::text), ', '::text ORDER BY p.share DESC, o.display_name) AS string_agg
           FROM (public.normalized_positions p
             JOIN public.normalized_owners o ON ((o.id = p.owner_id)))
          WHERE ((p.entry_id = e.id) AND (p.source = 'primary'::text))) AS ownership,
    ( SELECT string_agg(t.phrase, ' · '::text ORDER BY t.seq, t.phrase) AS string_agg
           FROM public.v_tracking t
          WHERE (t.entry_id = e.id)) AS tracking,
    x.points,
    x.realized_return AS payout
   FROM ((public.normalized_entries e
     JOIN public.normalized_calcuttas c ON ((c.id = e.calcutta_id)))
     LEFT JOIN public.normalized_expected_entry_results x ON ((x.entry_id = e.id)));


--
-- Name: v_owner_results; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_owner_results AS
 SELECT c.edition_number AS ed,
    c.name AS calcutta,
    c.sport,
    o.display_name AS owner,
    round(sum(p.share), 4) AS lots,
    round(sum((p.share * e.price)), 2) AS cost,
    round(sum((p.share * x.realized_return)), 2) AS payout
   FROM ((((public.normalized_positions p
     JOIN public.normalized_entries e ON ((e.id = p.entry_id)))
     JOIN public.normalized_calcuttas c ON ((c.id = e.calcutta_id)))
     JOIN public.normalized_owners o ON ((o.id = p.owner_id)))
     LEFT JOIN public.normalized_expected_entry_results x ON ((x.entry_id = e.id)))
  WHERE (p.source = 'primary'::text)
  GROUP BY c.edition_number, c.name, c.sport, o.display_name
  ORDER BY c.edition_number, (round(sum((p.share * x.realized_return)), 2)) DESC NULLS LAST;


--
-- Name: auction_consortia id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_consortia ALTER COLUMN id SET DEFAULT nextval('public.auction_consortia_id_seq'::regclass);


--
-- Name: auction_consortium_owners id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_consortium_owners ALTER COLUMN id SET DEFAULT nextval('public.auction_consortium_owners_id_seq'::regclass);


--
-- Name: auction_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_events ALTER COLUMN id SET DEFAULT nextval('public.auction_events_id_seq'::regclass);


--
-- Name: auction_lots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_lots ALTER COLUMN id SET DEFAULT nextval('public.auction_lots_id_seq'::regclass);


--
-- Name: auction_sale_allocations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_sale_allocations ALTER COLUMN id SET DEFAULT nextval('public.auction_sale_allocations_id_seq'::regclass);


--
-- Name: auction_sales id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_sales ALTER COLUMN id SET DEFAULT nextval('public.auction_sales_id_seq'::regclass);


--
-- Name: auction_sessions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_sessions ALTER COLUMN id SET DEFAULT nextval('public.auction_sessions_id_seq'::regclass);


--
-- Name: bidders id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bidders ALTER COLUMN id SET DEFAULT nextval('public.bidders_id_seq'::regclass);


--
-- Name: calcutta_calendars id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calcutta_calendars ALTER COLUMN id SET DEFAULT nextval('public.calcutta_calendars_id_seq'::regclass);


--
-- Name: calcutta_entries id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calcutta_entries ALTER COLUMN id SET DEFAULT nextval('public.calcutta_entries_id_seq'::regclass);


--
-- Name: calcutta_rules id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calcutta_rules ALTER COLUMN id SET DEFAULT nextval('public.calcutta_rules_id_seq'::regclass);


--
-- Name: calcuttas id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calcuttas ALTER COLUMN id SET DEFAULT nextval('public.calcuttas_id_seq'::regclass);


--
-- Name: calendar_contingent_games id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_contingent_games ALTER COLUMN id SET DEFAULT nextval('public.calendar_contingent_games_id_seq'::regclass);


--
-- Name: calendar_games id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_games ALTER COLUMN id SET DEFAULT nextval('public.calendar_games_id_seq'::regclass);


--
-- Name: calendar_participants id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_participants ALTER COLUMN id SET DEFAULT nextval('public.calendar_participants_id_seq'::regclass);


--
-- Name: calendar_pool_economics id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_pool_economics ALTER COLUMN id SET DEFAULT nextval('public.calendar_pool_economics_id_seq'::regclass);


--
-- Name: calendar_projection_candidates id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_projection_candidates ALTER COLUMN id SET DEFAULT nextval('public.calendar_projection_candidates_id_seq'::regclass);


--
-- Name: calendar_projection_snapshots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_projection_snapshots ALTER COLUMN id SET DEFAULT nextval('public.calendar_projection_snapshots_id_seq'::regclass);


--
-- Name: calendar_rounds id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_rounds ALTER COLUMN id SET DEFAULT nextval('public.calendar_rounds_id_seq'::regclass);


--
-- Name: calendar_rubric_values id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_rubric_values ALTER COLUMN id SET DEFAULT nextval('public.calendar_rubric_values_id_seq'::regclass);


--
-- Name: calendar_series id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_series ALTER COLUMN id SET DEFAULT nextval('public.calendar_series_id_seq'::regclass);


--
-- Name: calendar_slot_candidates id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_slot_candidates ALTER COLUMN id SET DEFAULT nextval('public.calendar_slot_candidates_id_seq'::regclass);


--
-- Name: calendar_slots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_slots ALTER COLUMN id SET DEFAULT nextval('public.calendar_slots_id_seq'::regclass);


--
-- Name: consortia id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consortia ALTER COLUMN id SET DEFAULT nextval('public.consortia_id_seq'::regclass);


--
-- Name: consortium_memberships id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consortium_memberships ALTER COLUMN id SET DEFAULT nextval('public.consortium_memberships_id_seq'::regclass);


--
-- Name: event_market_snapshots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_market_snapshots ALTER COLUMN id SET DEFAULT nextval('public.event_market_snapshots_id_seq'::regclass);


--
-- Name: event_projections id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_projections ALTER COLUMN id SET DEFAULT nextval('public.event_projections_id_seq'::regclass);


--
-- Name: events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events ALTER COLUMN id SET DEFAULT nextval('public.events_id_seq'::regclass);


--
-- Name: historical_calcutta_rosters id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.historical_calcutta_rosters ALTER COLUMN id SET DEFAULT nextval('public.historical_calcutta_rosters_id_seq'::regclass);


--
-- Name: import_runs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_runs ALTER COLUMN id SET DEFAULT nextval('public.import_runs_id_seq'::regclass);


--
-- Name: mtm_snapshot id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_snapshot ALTER COLUMN id SET DEFAULT nextval('public.mtm_snapshot_id_seq'::regclass);


--
-- Name: mtm_snapshots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_snapshots ALTER COLUMN id SET DEFAULT nextval('public.mtm_snapshots_id_seq'::regclass);


--
-- Name: nfl_games id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nfl_games ALTER COLUMN id SET DEFAULT nextval('public.nfl_games_id_seq'::regclass);


--
-- Name: normalized_calcuttas id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_calcuttas ALTER COLUMN id SET DEFAULT nextval('public.normalized_calcuttas_id_seq'::regclass);


--
-- Name: normalized_entries id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_entries ALTER COLUMN id SET DEFAULT nextval('public.normalized_entries_id_seq'::regclass);


--
-- Name: normalized_import_runs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_import_runs ALTER COLUMN id SET DEFAULT nextval('public.normalized_import_runs_id_seq'::regclass);


--
-- Name: normalized_owners id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_owners ALTER COLUMN id SET DEFAULT nextval('public.normalized_owners_id_seq'::regclass);


--
-- Name: normalized_positions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_positions ALTER COLUMN id SET DEFAULT nextval('public.normalized_positions_id_seq'::regclass);


--
-- Name: normalized_scoring_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_scoring_events ALTER COLUMN id SET DEFAULT nextval('public.normalized_scoring_events_id_seq'::regclass);


--
-- Name: normalized_scoring_rules id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_scoring_rules ALTER COLUMN id SET DEFAULT nextval('public.normalized_scoring_rules_id_seq'::regclass);


--
-- Name: normalized_teams id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_teams ALTER COLUMN id SET DEFAULT nextval('public.normalized_teams_id_seq'::regclass);


--
-- Name: normalized_trades id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_trades ALTER COLUMN id SET DEFAULT nextval('public.normalized_trades_id_seq'::regclass);


--
-- Name: ownership_adjustments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ownership_adjustments ALTER COLUMN id SET DEFAULT nextval('public.ownership_adjustments_id_seq'::regclass);


--
-- Name: payout_rules id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payout_rules ALTER COLUMN id SET DEFAULT nextval('public.payout_rules_id_seq'::regclass);


--
-- Name: positions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.positions ALTER COLUMN id SET DEFAULT nextval('public.positions_id_seq'::regclass);


--
-- Name: provider_team_identities id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_team_identities ALTER COLUMN id SET DEFAULT nextval('public.provider_team_identities_id_seq'::regclass);


--
-- Name: refresh_job_states id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refresh_job_states ALTER COLUMN id SET DEFAULT nextval('public.refresh_job_states_id_seq'::regclass);


--
-- Name: seasons id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seasons ALTER COLUMN id SET DEFAULT nextval('public.seasons_id_seq'::regclass);


--
-- Name: snapshot_metrics id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.snapshot_metrics ALTER COLUMN id SET DEFAULT nextval('public.snapshot_metrics_id_seq'::regclass);


--
-- Name: sport_periods id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sport_periods ALTER COLUMN id SET DEFAULT nextval('public.sport_periods_id_seq'::regclass);


--
-- Name: team_period_snapshots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_period_snapshots ALTER COLUMN id SET DEFAULT nextval('public.team_period_snapshots_id_seq'::regclass);


--
-- Name: team_results id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_results ALTER COLUMN id SET DEFAULT nextval('public.team_results_id_seq'::regclass);


--
-- Name: teams id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.teams ALTER COLUMN id SET DEFAULT nextval('public.teams_id_seq'::regclass);


--
-- Name: trades id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trades ALTER COLUMN id SET DEFAULT nextval('public.trades_id_seq'::regclass);


--
-- Name: app_schema_migrations app_schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_schema_migrations
    ADD CONSTRAINT app_schema_migrations_pkey PRIMARY KEY (version);


--
-- Name: auction_consortia auction_consortia_name_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_consortia
    ADD CONSTRAINT auction_consortia_name_unique UNIQUE (auction_id, display_name);


--
-- Name: auction_consortia auction_consortia_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_consortia
    ADD CONSTRAINT auction_consortia_pkey PRIMARY KEY (id);


--
-- Name: auction_consortium_owners auction_consortium_owners_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_consortium_owners
    ADD CONSTRAINT auction_consortium_owners_pkey PRIMARY KEY (id);


--
-- Name: auction_events auction_events_idempotency_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_events
    ADD CONSTRAINT auction_events_idempotency_unique UNIQUE (auction_id, idempotency_key);


--
-- Name: auction_events auction_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_events
    ADD CONSTRAINT auction_events_pkey PRIMARY KEY (id);


--
-- Name: auction_events auction_events_sequence_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_events
    ADD CONSTRAINT auction_events_sequence_unique UNIQUE (auction_id, sequence);


--
-- Name: auction_lots auction_lots_entry_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_lots
    ADD CONSTRAINT auction_lots_entry_unique UNIQUE (auction_id, entry_id);


--
-- Name: auction_lots auction_lots_external_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_lots
    ADD CONSTRAINT auction_lots_external_unique UNIQUE (auction_id, external_id);


--
-- Name: auction_lots auction_lots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_lots
    ADD CONSTRAINT auction_lots_pkey PRIMARY KEY (id);


--
-- Name: auction_sale_allocations auction_sale_allocations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_sale_allocations
    ADD CONSTRAINT auction_sale_allocations_pkey PRIMARY KEY (id);


--
-- Name: auction_sale_allocations auction_sale_allocations_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_sale_allocations
    ADD CONSTRAINT auction_sale_allocations_unique UNIQUE (sale_id, bidder_id);


--
-- Name: auction_sales auction_sales_lot_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_sales
    ADD CONSTRAINT auction_sales_lot_id_key UNIQUE (lot_id);


--
-- Name: auction_sales auction_sales_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_sales
    ADD CONSTRAINT auction_sales_pkey PRIMARY KEY (id);


--
-- Name: auction_sessions auction_sessions_calcutta_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_sessions
    ADD CONSTRAINT auction_sessions_calcutta_unique UNIQUE (calcutta_id);


--
-- Name: auction_sessions auction_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_sessions
    ADD CONSTRAINT auction_sessions_pkey PRIMARY KEY (id);


--
-- Name: bidders bidders_name_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bidders
    ADD CONSTRAINT bidders_name_unique UNIQUE (name);


--
-- Name: bidders bidders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bidders
    ADD CONSTRAINT bidders_pkey PRIMARY KEY (id);


--
-- Name: calcutta_calendars calcutta_calendars_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calcutta_calendars
    ADD CONSTRAINT calcutta_calendars_pkey PRIMARY KEY (id);


--
-- Name: calcutta_entries calcutta_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calcutta_entries
    ADD CONSTRAINT calcutta_entries_pkey PRIMARY KEY (id);


--
-- Name: calcutta_rules calcutta_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calcutta_rules
    ADD CONSTRAINT calcutta_rules_pkey PRIMARY KEY (id);


--
-- Name: calcuttas calcuttas_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calcuttas
    ADD CONSTRAINT calcuttas_pkey PRIMARY KEY (id);


--
-- Name: calendar_contingent_games calendar_contingent_games_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_contingent_games
    ADD CONSTRAINT calendar_contingent_games_pkey PRIMARY KEY (id);


--
-- Name: calendar_games calendar_games_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_games
    ADD CONSTRAINT calendar_games_pkey PRIMARY KEY (id);


--
-- Name: calendar_participants calendar_participants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_participants
    ADD CONSTRAINT calendar_participants_pkey PRIMARY KEY (id);


--
-- Name: calendar_pool_economics calendar_pool_economics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_pool_economics
    ADD CONSTRAINT calendar_pool_economics_pkey PRIMARY KEY (id);


--
-- Name: calendar_projection_candidates calendar_projection_candidates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_projection_candidates
    ADD CONSTRAINT calendar_projection_candidates_pkey PRIMARY KEY (id);


--
-- Name: calendar_projection_snapshots calendar_projection_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_projection_snapshots
    ADD CONSTRAINT calendar_projection_snapshots_pkey PRIMARY KEY (id);


--
-- Name: calendar_rounds calendar_rounds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_rounds
    ADD CONSTRAINT calendar_rounds_pkey PRIMARY KEY (id);


--
-- Name: calendar_rubric_values calendar_rubric_values_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_rubric_values
    ADD CONSTRAINT calendar_rubric_values_pkey PRIMARY KEY (id);


--
-- Name: calendar_series calendar_series_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_series
    ADD CONSTRAINT calendar_series_pkey PRIMARY KEY (id);


--
-- Name: calendar_slot_candidates calendar_slot_candidates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_slot_candidates
    ADD CONSTRAINT calendar_slot_candidates_pkey PRIMARY KEY (id);


--
-- Name: calendar_slots calendar_slots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_slots
    ADD CONSTRAINT calendar_slots_pkey PRIMARY KEY (id);


--
-- Name: competition_formats competition_formats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.competition_formats
    ADD CONSTRAINT competition_formats_pkey PRIMARY KEY (key);


--
-- Name: consortia consortia_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consortia
    ADD CONSTRAINT consortia_pkey PRIMARY KEY (id);


--
-- Name: consortium_memberships consortium_memberships_no_overlap; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consortium_memberships
    ADD CONSTRAINT consortium_memberships_no_overlap EXCLUDE USING gist (bidder_id WITH =, daterange(from_date, COALESCE(to_date, 'infinity'::date), '[)'::text) WITH &&);


--
-- Name: consortium_memberships consortium_memberships_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consortium_memberships
    ADD CONSTRAINT consortium_memberships_pkey PRIMARY KEY (id);


--
-- Name: event_market_snapshots event_market_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_market_snapshots
    ADD CONSTRAINT event_market_snapshots_pkey PRIMARY KEY (id);


--
-- Name: event_projections event_projections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_projections
    ADD CONSTRAINT event_projections_pkey PRIMARY KEY (id);


--
-- Name: events events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_pkey PRIMARY KEY (id);


--
-- Name: format_periods format_periods_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.format_periods
    ADD CONSTRAINT format_periods_pkey PRIMARY KEY (format_key, key);


--
-- Name: historical_calcutta_links historical_calcutta_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.historical_calcutta_links
    ADD CONSTRAINT historical_calcutta_links_pkey PRIMARY KEY (normalized_calcutta_id);


--
-- Name: historical_calcutta_rosters historical_calcutta_rosters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.historical_calcutta_rosters
    ADD CONSTRAINT historical_calcutta_rosters_pkey PRIMARY KEY (id);


--
-- Name: import_runs import_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_runs
    ADD CONSTRAINT import_runs_pkey PRIMARY KEY (id);


--
-- Name: listener_sessions listener_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.listener_sessions
    ADD CONSTRAINT listener_sessions_pkey PRIMARY KEY (id);


--
-- Name: listener_tickets listener_tickets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.listener_tickets
    ADD CONSTRAINT listener_tickets_pkey PRIMARY KEY (hash);


--
-- Name: listener_transcript_events listener_transcript_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.listener_transcript_events
    ADD CONSTRAINT listener_transcript_events_pkey PRIMARY KEY (id);


--
-- Name: listener_transcript_events listener_transcript_session_event_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.listener_transcript_events
    ADD CONSTRAINT listener_transcript_session_event_unique UNIQUE (listener_session_id, event_id);


--
-- Name: mcp_oauth_authorization_codes mcp_oauth_authorization_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_authorization_codes
    ADD CONSTRAINT mcp_oauth_authorization_codes_pkey PRIMARY KEY (code_hash);


--
-- Name: mcp_oauth_clients mcp_oauth_clients_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_clients
    ADD CONSTRAINT mcp_oauth_clients_pkey PRIMARY KEY (client_id);


--
-- Name: mcp_oauth_tokens mcp_oauth_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_tokens
    ADD CONSTRAINT mcp_oauth_tokens_pkey PRIMARY KEY (token_hash);


--
-- Name: mtm_actuals_request mtm_actuals_request_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_actuals_request
    ADD CONSTRAINT mtm_actuals_request_pkey PRIMARY KEY (pool_id);


--
-- Name: mtm_calibration_metric mtm_calibration_metric_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_calibration_metric
    ADD CONSTRAINT mtm_calibration_metric_pkey PRIMARY KEY (id);


--
-- Name: mtm_canonical_period_selection mtm_canonical_period_selection_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_canonical_period_selection
    ADD CONSTRAINT mtm_canonical_period_selection_pkey PRIMARY KEY (id);


--
-- Name: mtm_game_conditional mtm_game_conditional_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_game_conditional
    ADD CONSTRAINT mtm_game_conditional_pkey PRIMARY KEY (id);


--
-- Name: mtm_job_leases mtm_job_leases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_job_leases
    ADD CONSTRAINT mtm_job_leases_pkey PRIMARY KEY (pool_id);


--
-- Name: mtm_job_runs mtm_job_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_job_runs
    ADD CONSTRAINT mtm_job_runs_pkey PRIMARY KEY (run_id);


--
-- Name: mtm_snapshot mtm_snapshot_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_snapshot
    ADD CONSTRAINT mtm_snapshot_pkey PRIMARY KEY (id);


--
-- Name: mtm_snapshots mtm_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_snapshots
    ADD CONSTRAINT mtm_snapshots_pkey PRIMARY KEY (id);


--
-- Name: mtm_valuation_game mtm_valuation_game_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_valuation_game
    ADD CONSTRAINT mtm_valuation_game_pkey PRIMARY KEY (id);


--
-- Name: mtm_valuation_version mtm_valuation_version_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_valuation_version
    ADD CONSTRAINT mtm_valuation_version_pkey PRIMARY KEY (id);


--
-- Name: nfl_games nfl_games_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nfl_games
    ADD CONSTRAINT nfl_games_pkey PRIMARY KEY (id);


--
-- Name: normalized_calcutta_owners normalized_calcutta_owners_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_calcutta_owners
    ADD CONSTRAINT normalized_calcutta_owners_pkey PRIMARY KEY (calcutta_id, owner_id);


--
-- Name: normalized_calcuttas normalized_calcuttas_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_calcuttas
    ADD CONSTRAINT normalized_calcuttas_pkey PRIMARY KEY (id);


--
-- Name: normalized_entries normalized_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_entries
    ADD CONSTRAINT normalized_entries_pkey PRIMARY KEY (id);


--
-- Name: normalized_entry_teams normalized_entry_teams_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_entry_teams
    ADD CONSTRAINT normalized_entry_teams_pkey PRIMARY KEY (entry_id, team_id);


--
-- Name: normalized_expected_entry_results normalized_expected_entry_results_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_expected_entry_results
    ADD CONSTRAINT normalized_expected_entry_results_pkey PRIMARY KEY (entry_id);


--
-- Name: normalized_expected_owner_results normalized_expected_owner_results_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_expected_owner_results
    ADD CONSTRAINT normalized_expected_owner_results_pkey PRIMARY KEY (calcutta_id, owner_id);


--
-- Name: normalized_import_runs normalized_import_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_import_runs
    ADD CONSTRAINT normalized_import_runs_pkey PRIMARY KEY (id);


--
-- Name: normalized_owners normalized_owners_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_owners
    ADD CONSTRAINT normalized_owners_pkey PRIMARY KEY (id);


--
-- Name: normalized_positions normalized_positions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_positions
    ADD CONSTRAINT normalized_positions_pkey PRIMARY KEY (id);


--
-- Name: normalized_scoring_events normalized_scoring_events_entry_period_metric_idx; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_scoring_events
    ADD CONSTRAINT normalized_scoring_events_entry_period_metric_idx UNIQUE NULLS NOT DISTINCT (entry_id, period_key, metric);


--
-- Name: normalized_scoring_events normalized_scoring_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_scoring_events
    ADD CONSTRAINT normalized_scoring_events_pkey PRIMARY KEY (id);


--
-- Name: normalized_scoring_rules normalized_scoring_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_scoring_rules
    ADD CONSTRAINT normalized_scoring_rules_pkey PRIMARY KEY (id);


--
-- Name: normalized_teams normalized_teams_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_teams
    ADD CONSTRAINT normalized_teams_pkey PRIMARY KEY (id);


--
-- Name: normalized_trades normalized_trades_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_trades
    ADD CONSTRAINT normalized_trades_pkey PRIMARY KEY (id);


--
-- Name: ownership_adjustments ownership_adjustments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ownership_adjustments
    ADD CONSTRAINT ownership_adjustments_pkey PRIMARY KEY (id);


--
-- Name: payout_rules payout_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payout_rules
    ADD CONSTRAINT payout_rules_pkey PRIMARY KEY (id);


--
-- Name: positions positions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.positions
    ADD CONSTRAINT positions_pkey PRIMARY KEY (id);


--
-- Name: provider_team_identities provider_team_identities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_team_identities
    ADD CONSTRAINT provider_team_identities_pkey PRIMARY KEY (id);


--
-- Name: refresh_job_states refresh_job_states_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refresh_job_states
    ADD CONSTRAINT refresh_job_states_pkey PRIMARY KEY (id);


--
-- Name: seasons seasons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seasons
    ADD CONSTRAINT seasons_pkey PRIMARY KEY (id);


--
-- Name: seasons seasons_year_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seasons
    ADD CONSTRAINT seasons_year_unique UNIQUE (year);


--
-- Name: snapshot_metrics snapshot_metrics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.snapshot_metrics
    ADD CONSTRAINT snapshot_metrics_pkey PRIMARY KEY (id);


--
-- Name: sport_periods sport_periods_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sport_periods
    ADD CONSTRAINT sport_periods_pkey PRIMARY KEY (id);


--
-- Name: team_period_snapshots team_period_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_period_snapshots
    ADD CONSTRAINT team_period_snapshots_pkey PRIMARY KEY (id);


--
-- Name: team_results team_results_team_id_season_id_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_results
    ADD CONSTRAINT team_results_team_id_season_id_pk PRIMARY KEY (team_id, season_id);


--
-- Name: team_season_auctions team_season_auctions_team_id_season_id_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_season_auctions
    ADD CONSTRAINT team_season_auctions_team_id_season_id_pk PRIMARY KEY (team_id, season_id);


--
-- Name: teams teams_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.teams
    ADD CONSTRAINT teams_pkey PRIMARY KEY (id);


--
-- Name: trades trades_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trades
    ADD CONSTRAINT trades_pkey PRIMARY KEY (id);


--
-- Name: auction_consortia_bidder_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX auction_consortia_bidder_idx ON public.auction_consortia USING btree (auction_id, bidder_id) WHERE (bidder_id IS NOT NULL);


--
-- Name: auction_consortium_owners_consortium_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX auction_consortium_owners_consortium_idx ON public.auction_consortium_owners USING btree (consortium_id, bidder_id);


--
-- Name: auction_consortium_owners_consortium_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX auction_consortium_owners_consortium_order_idx ON public.auction_consortium_owners USING btree (consortium_id, id);


--
-- Name: auction_consortium_owners_identity_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX auction_consortium_owners_identity_idx ON public.auction_consortium_owners USING btree (auction_id, bidder_id);


--
-- Name: auction_lots_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX auction_lots_status_idx ON public.auction_lots USING btree (auction_id, status);


--
-- Name: cal_cal_calcutta_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cal_cal_calcutta_uq ON public.calcutta_calendars USING btree (calcutta_id);


--
-- Name: cal_con_key_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cal_con_key_uq ON public.calendar_contingent_games USING btree (game_id, prerequisite_slot_id, outcome);


--
-- Name: cal_eco_key_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cal_eco_key_uq ON public.calendar_pool_economics USING btree (calendar_id, key);


--
-- Name: cal_gam_slt_num_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cal_gam_slt_num_uq ON public.calendar_games USING btree (slot_id, game_number);


--
-- Name: cal_par_cal_team_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cal_par_cal_team_uq ON public.calendar_participants USING btree (calendar_id, team_id);


--
-- Name: cal_pcan_key_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cal_pcan_key_uq ON public.calendar_projection_candidates USING btree (projection_id, participant_id);


--
-- Name: cal_prj_slt_mtm_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cal_prj_slt_mtm_uq ON public.calendar_projection_snapshots USING btree (slot_id, mtm_snapshot_id);


--
-- Name: cal_rnd_cal_seq_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cal_rnd_cal_seq_uq ON public.calendar_rounds USING btree (calendar_id, sequence);


--
-- Name: cal_rub_label_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cal_rub_label_uq ON public.calendar_rubric_values USING btree (calendar_id, label);


--
-- Name: cal_slt_rnd_num_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cal_slt_rnd_num_uq ON public.calendar_slots USING btree (round_id, slot_number);


--
-- Name: calcutta_entries_calcutta_team_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX calcutta_entries_calcutta_team_idx ON public.calcutta_entries USING btree (calcutta_id, team_id);


--
-- Name: calcutta_entries_team_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX calcutta_entries_team_idx ON public.calcutta_entries USING btree (team_id);


--
-- Name: calcutta_rules_calcutta_rule_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX calcutta_rules_calcutta_rule_idx ON public.calcutta_rules USING btree (calcutta_id, rule_name);


--
-- Name: calcuttas_canonical_season_sport_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX calcuttas_canonical_season_sport_idx ON public.calcuttas USING btree (season_id, sport) WHERE (is_canonical = true);


--
-- Name: calcuttas_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX calcuttas_name_idx ON public.calcuttas USING btree (name);


--
-- Name: calcuttas_season_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX calcuttas_season_idx ON public.calcuttas USING btree (season_id);


--
-- Name: consortia_name_lower_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX consortia_name_lower_unique ON public.consortia USING btree (lower(name));


--
-- Name: consortium_memberships_bidder_dates_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX consortium_memberships_bidder_dates_idx ON public.consortium_memberships USING btree (bidder_id, from_date, to_date);


--
-- Name: consortium_memberships_consortium_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX consortium_memberships_consortium_idx ON public.consortium_memberships USING btree (consortium_id);


--
-- Name: consortium_memberships_exact_interval_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX consortium_memberships_exact_interval_idx ON public.consortium_memberships USING btree (bidder_id, consortium_id, from_date);


--
-- Name: consortium_memberships_one_active_bidder_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX consortium_memberships_one_active_bidder_idx ON public.consortium_memberships USING btree (bidder_id) WHERE (to_date IS NULL);


--
-- Name: event_market_snapshots_event_source_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX event_market_snapshots_event_source_time_idx ON public.event_market_snapshots USING btree (event_id, source, snapshot_at);


--
-- Name: event_market_snapshots_event_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_market_snapshots_event_time_idx ON public.event_market_snapshots USING btree (event_id, snapshot_at);


--
-- Name: event_projections_event_model_source_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX event_projections_event_model_source_time_idx ON public.event_projections USING btree (event_id, model_name, source, snapshot_at);


--
-- Name: event_projections_event_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_projections_event_time_idx ON public.event_projections USING btree (event_id, snapshot_at);


--
-- Name: events_away_team_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_away_team_idx ON public.events USING btree (away_team_id);


--
-- Name: events_home_team_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_home_team_idx ON public.events USING btree (home_team_id);


--
-- Name: events_non_mlb_week_matchup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX events_non_mlb_week_matchup_idx ON public.events USING btree (season_id, sport, competition, week, away_team_id, home_team_id) WHERE (sport <> 'MLB'::text);


--
-- Name: events_season_scope_source_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX events_season_scope_source_event_idx ON public.events USING btree (season_id, sport, competition, source, source_event_id);


--
-- Name: events_season_scope_week_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_season_scope_week_idx ON public.events USING btree (season_id, sport, competition, week);


--
-- Name: format_periods_format_seq_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX format_periods_format_seq_idx ON public.format_periods USING btree (format_key, seq);


--
-- Name: historical_calcutta_links_legacy_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX historical_calcutta_links_legacy_idx ON public.historical_calcutta_links USING btree (legacy_calcutta_id);


--
-- Name: historical_calcutta_rosters_bidder_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX historical_calcutta_rosters_bidder_idx ON public.historical_calcutta_rosters USING btree (calcutta_id, bidder_id);


--
-- Name: historical_calcutta_rosters_consortium_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX historical_calcutta_rosters_consortium_idx ON public.historical_calcutta_rosters USING btree (consortium_id);


--
-- Name: historical_calcutta_rosters_pool_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX historical_calcutta_rosters_pool_owner_idx ON public.historical_calcutta_rosters USING btree (calcutta_id, owner_id) WHERE (owner_id IS NOT NULL);


--
-- Name: historical_calcutta_rosters_source_label_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX historical_calcutta_rosters_source_label_idx ON public.historical_calcutta_rosters USING btree (calcutta_id, source_owner_label);


--
-- Name: import_runs_season_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX import_runs_season_created_idx ON public.import_runs USING btree (season_id, created_at);


--
-- Name: import_runs_season_source_hash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX import_runs_season_source_hash_idx ON public.import_runs USING btree (season_id, source, source_hash);


--
-- Name: listener_sessions_auction_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX listener_sessions_auction_idx ON public.listener_sessions USING btree (auction_id);


--
-- Name: listener_tickets_expiry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX listener_tickets_expiry_idx ON public.listener_tickets USING btree (expires_at);


--
-- Name: listener_transcript_auction_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX listener_transcript_auction_time_idx ON public.listener_transcript_events USING btree (listener_session_id, received_at);


--
-- Name: mcp_oauth_codes_client_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_oauth_codes_client_idx ON public.mcp_oauth_authorization_codes USING btree (client_id);


--
-- Name: mcp_oauth_codes_expires_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_oauth_codes_expires_idx ON public.mcp_oauth_authorization_codes USING btree (expires_at);


--
-- Name: mcp_oauth_tokens_client_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_oauth_tokens_client_idx ON public.mcp_oauth_tokens USING btree (client_id);


--
-- Name: mcp_oauth_tokens_expires_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_oauth_tokens_expires_idx ON public.mcp_oauth_tokens USING btree (expires_at);


--
-- Name: mtm_actuals_request_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_actuals_request_status_idx ON public.mtm_actuals_request USING btree (status, next_attempt_at);


--
-- Name: mtm_cal_metric_snapshot_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_cal_metric_snapshot_idx ON public.mtm_calibration_metric USING btree (snapshot_id);


--
-- Name: mtm_cal_metric_snapshot_key_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mtm_cal_metric_snapshot_key_idx ON public.mtm_calibration_metric USING btree (snapshot_id, metric_key);


--
-- Name: mtm_entry_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mtm_entry_date_idx ON public.mtm_snapshots USING btree (entry_id, snapshot_date);


--
-- Name: mtm_entry_key_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mtm_entry_key_idx ON public.mtm_snapshots USING btree (entry_id, snapshot_key) WHERE (snapshot_key IS NOT NULL);


--
-- Name: mtm_entry_valuation_snapshot_entry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mtm_entry_valuation_snapshot_entry_idx ON public.mtm_entry_valuation USING btree (snapshot_id, entry_id);


--
-- Name: mtm_game_cond_snapshot_event_entry_outcome_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mtm_game_cond_snapshot_event_entry_outcome_idx ON public.mtm_game_conditional USING btree (snapshot_id, event_id, entry_id, outcome);


--
-- Name: mtm_game_cond_snapshot_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_game_cond_snapshot_event_idx ON public.mtm_game_conditional USING btree (snapshot_id, event_id);


--
-- Name: mtm_job_runs_pool_started_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_job_runs_pool_started_idx ON public.mtm_job_runs USING btree (pool_id, started_at);


--
-- Name: mtm_market_quote_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_market_quote_event_idx ON public.mtm_market_quote USING btree (event_id);


--
-- Name: mtm_market_quote_provider_contract_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_market_quote_provider_contract_idx ON public.mtm_market_quote USING btree (provider, contract);


--
-- Name: mtm_market_quote_reference_lookup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_market_quote_reference_lookup_idx ON public.mtm_market_quote USING btree (source, event_id, market_ticker, outcome, strike, reference_price) WHERE (reference_price IS NOT NULL);


--
-- Name: mtm_market_quote_snapshot_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_market_quote_snapshot_idx ON public.mtm_market_quote USING btree (snapshot_id);


--
-- Name: mtm_market_quote_snapshot_observation_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mtm_market_quote_snapshot_observation_idx ON public.mtm_market_quote USING btree (snapshot_id, observation_id) WHERE (observation_id IS NOT NULL);


--
-- Name: mtm_market_quote_snapshot_ticker_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mtm_market_quote_snapshot_ticker_idx ON public.mtm_market_quote USING btree (snapshot_id, market_ticker);


--
-- Name: mtm_period_sel_history_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_period_sel_history_idx ON public.mtm_canonical_period_selection USING btree (pool_id, sport_period_id, snapshot_id);


--
-- Name: mtm_period_sel_latest_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_period_sel_latest_idx ON public.mtm_canonical_period_selection USING btree (pool_id, sport_period_id, selected_at DESC NULLS LAST);


--
-- Name: mtm_period_sel_pool_period_snapshot_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mtm_period_sel_pool_period_snapshot_uq ON public.mtm_canonical_period_selection USING btree (pool_id, sport_period_id, snapshot_id);


--
-- Name: mtm_snapshot_pool_as_of_hour_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_snapshot_pool_as_of_hour_idx ON public.mtm_snapshot USING btree (pool_id, as_of_hour);


--
-- Name: mtm_snapshot_pool_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_snapshot_pool_created_idx ON public.mtm_snapshot USING btree (pool_id, created_at);


--
-- Name: mtm_snapshots_entry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_snapshots_entry_idx ON public.mtm_snapshots USING btree (entry_id);


--
-- Name: mtm_snapshots_season_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_snapshots_season_idx ON public.mtm_snapshots USING btree (season_id);


--
-- Name: mtm_team_projection_snapshot_team_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mtm_team_projection_snapshot_team_idx ON public.mtm_team_projection USING btree (snapshot_id, team);


--
-- Name: mtm_val_game_one_provisional_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mtm_val_game_one_provisional_idx ON public.mtm_valuation_game USING btree (version_id) WHERE is_provisional;


--
-- Name: mtm_val_game_version_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mtm_val_game_version_event_idx ON public.mtm_valuation_game USING btree (version_id, event_id);


--
-- Name: mtm_val_game_version_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_val_game_version_status_idx ON public.mtm_valuation_game USING btree (version_id, linkage_status);


--
-- Name: mtm_val_version_one_current_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mtm_val_version_one_current_idx ON public.mtm_valuation_version USING btree (pool_id) WHERE (status = 'current'::text);


--
-- Name: mtm_val_version_pool_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_val_version_pool_created_idx ON public.mtm_valuation_version USING btree (pool_id, created_at);


--
-- Name: mtm_val_version_source_snapshot_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtm_val_version_source_snapshot_idx ON public.mtm_valuation_version USING btree (source_snapshot_id);


--
-- Name: nfl_games_away_team_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX nfl_games_away_team_idx ON public.nfl_games USING btree (away_team_id);


--
-- Name: nfl_games_home_team_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX nfl_games_home_team_idx ON public.nfl_games USING btree (home_team_id);


--
-- Name: nfl_games_season_period_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX nfl_games_season_period_idx ON public.nfl_games USING btree (season_id, period_sequence);


--
-- Name: nfl_games_season_source_game_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX nfl_games_season_source_game_idx ON public.nfl_games USING btree (season_id, source, source_game_id);


--
-- Name: normalized_calcutta_owners_label_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX normalized_calcutta_owners_label_idx ON public.normalized_calcutta_owners USING btree (calcutta_id, label);


--
-- Name: normalized_calcuttas_edition_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX normalized_calcuttas_edition_idx ON public.normalized_calcuttas USING btree (edition_number);


--
-- Name: normalized_calcuttas_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX normalized_calcuttas_name_idx ON public.normalized_calcuttas USING btree (name);


--
-- Name: normalized_entries_calcutta_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX normalized_entries_calcutta_idx ON public.normalized_entries USING btree (calcutta_id);


--
-- Name: normalized_entries_calcutta_label_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX normalized_entries_calcutta_label_idx ON public.normalized_entries USING btree (calcutta_id, label);


--
-- Name: normalized_import_runs_edition_source_hash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX normalized_import_runs_edition_source_hash_idx ON public.normalized_import_runs USING btree (edition_number, source, source_hash);


--
-- Name: normalized_owners_display_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX normalized_owners_display_name_idx ON public.normalized_owners USING btree (display_name);


--
-- Name: normalized_positions_entry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX normalized_positions_entry_idx ON public.normalized_positions USING btree (entry_id);


--
-- Name: normalized_scoring_events_entry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX normalized_scoring_events_entry_idx ON public.normalized_scoring_events USING btree (entry_id);


--
-- Name: normalized_scoring_rules_calcutta_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX normalized_scoring_rules_calcutta_idx ON public.normalized_scoring_rules USING btree (calcutta_id);


--
-- Name: normalized_teams_sport_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX normalized_teams_sport_name_idx ON public.normalized_teams USING btree (sport, name);


--
-- Name: normalized_trades_calcutta_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX normalized_trades_calcutta_idx ON public.normalized_trades USING btree (calcutta_id);


--
-- Name: normalized_trades_entry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX normalized_trades_entry_idx ON public.normalized_trades USING btree (entry_id);


--
-- Name: payout_rules_calcutta_metric_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX payout_rules_calcutta_metric_idx ON public.payout_rules USING btree (calcutta_id, metric);


--
-- Name: positions_bidder_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX positions_bidder_idx ON public.positions USING btree (bidder_id);


--
-- Name: positions_entry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX positions_entry_idx ON public.positions USING btree (entry_id);


--
-- Name: positions_primary_entry_bidder_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX positions_primary_entry_bidder_idx ON public.positions USING btree (entry_id, bidder_id) WHERE (source = 'primary'::text);


--
-- Name: positions_source_trade_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX positions_source_trade_idx ON public.positions USING btree (entry_id, bidder_id, source, trade_id);


--
-- Name: positions_trade_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX positions_trade_idx ON public.positions USING btree (trade_id);


--
-- Name: provider_team_identities_scope_provider_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX provider_team_identities_scope_provider_id_idx ON public.provider_team_identities USING btree (sport, competition, provider, provider_team_id);


--
-- Name: provider_team_identities_team_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX provider_team_identities_team_idx ON public.provider_team_identities USING btree (team_id);


--
-- Name: refresh_job_states_season_scope_job_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX refresh_job_states_season_scope_job_idx ON public.refresh_job_states USING btree (season_id, sport, competition, job);


--
-- Name: snapshot_metrics_calcutta_entry_period_basis_metric_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX snapshot_metrics_calcutta_entry_period_basis_metric_idx ON public.snapshot_metrics USING btree (calcutta_id, entry_id, period_id, basis, metric) WHERE (entry_id IS NOT NULL);


--
-- Name: snapshot_metrics_calcutta_period_basis_metric_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX snapshot_metrics_calcutta_period_basis_metric_idx ON public.snapshot_metrics USING btree (calcutta_id, period_id, basis, metric) WHERE (entry_id IS NULL);


--
-- Name: snapshot_metrics_entry_basis_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX snapshot_metrics_entry_basis_idx ON public.snapshot_metrics USING btree (entry_id, basis);


--
-- Name: snapshot_metrics_period_basis_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX snapshot_metrics_period_basis_idx ON public.snapshot_metrics USING btree (period_id, basis);


--
-- Name: sport_periods_competition_sequence_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX sport_periods_competition_sequence_idx ON public.sport_periods USING btree (sport, competition, sequence);


--
-- Name: team_period_snapshots_entry_period_basis_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX team_period_snapshots_entry_period_basis_idx ON public.team_period_snapshots USING btree (entry_id, period_id, basis);


--
-- Name: team_results_season_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX team_results_season_idx ON public.team_results USING btree (season_id);


--
-- Name: team_season_auctions_season_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX team_season_auctions_season_idx ON public.team_season_auctions USING btree (season_id);


--
-- Name: teams_sport_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX teams_sport_name_idx ON public.teams USING btree (sport, name);


--
-- Name: trades_entry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX trades_entry_idx ON public.trades USING btree (entry_id);


--
-- Name: trades_season_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX trades_season_idx ON public.trades USING btree (season_id);


--
-- Name: trades_season_team_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX trades_season_team_idx ON public.trades USING btree (season_id, team_id);


--
-- Name: trades_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX trades_status_idx ON public.trades USING btree (status);


--
-- Name: calcutta_calendars cal_calendar_immutable_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cal_calendar_immutable_guard BEFORE UPDATE ON public.calcutta_calendars FOR EACH ROW EXECUTE FUNCTION public.cal_calendar_integrity_guard();


--
-- Name: calcutta_entries cal_entry_calendar_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER cal_entry_calendar_guard AFTER DELETE OR UPDATE ON public.calcutta_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.cal_calendar_integrity_guard();


--
-- Name: mtm_snapshot cal_mtm_identity_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cal_mtm_identity_guard BEFORE UPDATE ON public.mtm_snapshot FOR EACH ROW EXECUTE FUNCTION public.cal_calendar_integrity_guard();


--
-- Name: calendar_participants cal_participant_immutable_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cal_participant_immutable_guard BEFORE UPDATE ON public.calendar_participants FOR EACH ROW EXECUTE FUNCTION public.cal_calendar_integrity_guard();


--
-- Name: calendar_projection_candidates cal_projection_candidate_identity_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cal_projection_candidate_identity_guard BEFORE UPDATE ON public.calendar_projection_candidates FOR EACH ROW EXECUTE FUNCTION public.cal_calendar_integrity_guard();


--
-- Name: calendar_projection_snapshots cal_projection_identity_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cal_projection_identity_guard BEFORE UPDATE ON public.calendar_projection_snapshots FOR EACH ROW EXECUTE FUNCTION public.cal_calendar_integrity_guard();


--
-- Name: calendar_projection_candidates cal_projection_set_candidate_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER cal_projection_set_candidate_guard AFTER INSERT OR DELETE OR UPDATE ON public.calendar_projection_candidates DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.cal_projection_set_guard();


--
-- Name: calendar_projection_snapshots cal_projection_set_parent_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER cal_projection_set_parent_guard AFTER INSERT OR DELETE OR UPDATE ON public.calendar_projection_snapshots DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.cal_projection_set_guard();


--
-- Name: calendar_rounds cal_round_immutable_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cal_round_immutable_guard BEFORE UPDATE ON public.calendar_rounds FOR EACH ROW EXECUTE FUNCTION public.cal_calendar_integrity_guard();


--
-- Name: calendar_slots cal_slot_immutable_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cal_slot_immutable_guard BEFORE UPDATE ON public.calendar_slots FOR EACH ROW EXECUTE FUNCTION public.cal_calendar_integrity_guard();


--
-- Name: calendar_slot_candidates cal_validate_candidate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cal_validate_candidate BEFORE INSERT OR UPDATE ON public.calendar_slot_candidates FOR EACH ROW EXECUTE FUNCTION public.cal_validate_calendar_links();


--
-- Name: calendar_contingent_games cal_validate_contingent; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cal_validate_contingent BEFORE INSERT OR UPDATE ON public.calendar_contingent_games FOR EACH ROW EXECUTE FUNCTION public.cal_validate_calendar_links();


--
-- Name: calendar_games cal_validate_game; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cal_validate_game BEFORE INSERT OR UPDATE ON public.calendar_games FOR EACH ROW EXECUTE FUNCTION public.cal_validate_calendar_links();


--
-- Name: calendar_participants cal_validate_participant; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cal_validate_participant BEFORE INSERT OR UPDATE ON public.calendar_participants FOR EACH ROW EXECUTE FUNCTION public.cal_validate_calendar_links();


--
-- Name: calendar_projection_snapshots cal_validate_projection; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cal_validate_projection BEFORE INSERT OR UPDATE ON public.calendar_projection_snapshots FOR EACH ROW EXECUTE FUNCTION public.cal_validate_calendar_links();


--
-- Name: calendar_projection_candidates cal_validate_projection_candidate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cal_validate_projection_candidate BEFORE INSERT OR UPDATE ON public.calendar_projection_candidates FOR EACH ROW EXECUTE FUNCTION public.cal_validate_calendar_links();


--
-- Name: calendar_slots cal_validate_slot; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cal_validate_slot BEFORE INSERT OR UPDATE ON public.calendar_slots FOR EACH ROW EXECUTE FUNCTION public.cal_validate_calendar_links();


--
-- Name: mtm_entry_valuation mtm_current_entry_valuation_immutable; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER mtm_current_entry_valuation_immutable BEFORE INSERT OR DELETE OR UPDATE ON public.mtm_entry_valuation FOR EACH ROW EXECUTE FUNCTION public.mtm_current_payload_guard();


--
-- Name: mtm_game_conditional mtm_current_game_conditional_immutable; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER mtm_current_game_conditional_immutable BEFORE INSERT OR DELETE OR UPDATE ON public.mtm_game_conditional FOR EACH ROW EXECUTE FUNCTION public.mtm_current_payload_guard();


--
-- Name: mtm_snapshot mtm_current_source_immutable; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER mtm_current_source_immutable BEFORE DELETE OR UPDATE ON public.mtm_snapshot FOR EACH ROW EXECUTE FUNCTION public.mtm_current_source_guard();


--
-- Name: mtm_valuation_version mtm_pending_replacement_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER mtm_pending_replacement_guard BEFORE INSERT OR UPDATE ON public.mtm_valuation_version FOR EACH ROW WHEN ((new.mark_type = 'pending_recalculation'::text)) EXECUTE FUNCTION public.mtm_pending_replacement_guard();


--
-- Name: mtm_canonical_period_selection mtm_period_selection_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER mtm_period_selection_append_only BEFORE INSERT OR DELETE OR UPDATE ON public.mtm_canonical_period_selection FOR EACH ROW EXECUTE FUNCTION public.mtm_period_selection_guard();


--
-- Name: mtm_valuation_game mtm_valuation_game_admin_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER mtm_valuation_game_admin_delete BEFORE DELETE ON public.mtm_valuation_game FOR EACH ROW EXECUTE FUNCTION public.mtm_admin_attempt_delete_guard();


--
-- Name: mtm_valuation_game mtm_valuation_game_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER mtm_valuation_game_append_only BEFORE INSERT OR UPDATE ON public.mtm_valuation_game FOR EACH ROW EXECUTE FUNCTION public.mtm_valuation_game_guard();


--
-- Name: mtm_valuation_version mtm_valuation_version_admin_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER mtm_valuation_version_admin_delete BEFORE DELETE ON public.mtm_valuation_version FOR EACH ROW EXECUTE FUNCTION public.mtm_admin_attempt_delete_guard();


--
-- Name: mtm_valuation_version mtm_valuation_version_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER mtm_valuation_version_append_only BEFORE INSERT OR UPDATE ON public.mtm_valuation_version FOR EACH ROW WHEN ((new.mark_type <> 'pending_recalculation'::text)) EXECUTE FUNCTION public.mtm_valuation_version_guard();


--
-- Name: normalized_positions normalized_positions_net_one; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER normalized_positions_net_one AFTER INSERT OR DELETE OR UPDATE ON public.normalized_positions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.enforce_normalized_entry_ownership_total();


--
-- Name: positions positions_entry_ownership_total; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER positions_entry_ownership_total AFTER INSERT OR DELETE OR UPDATE ON public.positions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.enforce_positions_entry_ownership_total();


--
-- Name: positions positions_primary_approved_trade_immutable; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER positions_primary_approved_trade_immutable BEFORE INSERT OR DELETE OR UPDATE ON public.positions FOR EACH ROW EXECUTE FUNCTION public.prevent_approved_trade_primary_position_change();


--
-- Name: trades trades_populate_entry_id; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trades_populate_entry_id BEFORE INSERT OR UPDATE OF season_id, team_id, entry_id ON public.trades FOR EACH ROW EXECUTE FUNCTION public.populate_trade_entry_id();


--
-- Name: auction_consortia auction_consortia_auction_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_consortia
    ADD CONSTRAINT auction_consortia_auction_id_fkey FOREIGN KEY (auction_id) REFERENCES public.auction_sessions(id) ON DELETE CASCADE;


--
-- Name: auction_consortia auction_consortia_bidder_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_consortia
    ADD CONSTRAINT auction_consortia_bidder_id_fkey FOREIGN KEY (bidder_id) REFERENCES public.bidders(id);


--
-- Name: auction_consortium_owners auction_consortium_owners_auction_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_consortium_owners
    ADD CONSTRAINT auction_consortium_owners_auction_id_fkey FOREIGN KEY (auction_id) REFERENCES public.auction_sessions(id) ON DELETE CASCADE;


--
-- Name: auction_consortium_owners auction_consortium_owners_bidder_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_consortium_owners
    ADD CONSTRAINT auction_consortium_owners_bidder_id_fkey FOREIGN KEY (bidder_id) REFERENCES public.bidders(id);


--
-- Name: auction_consortium_owners auction_consortium_owners_consortium_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_consortium_owners
    ADD CONSTRAINT auction_consortium_owners_consortium_id_fkey FOREIGN KEY (consortium_id) REFERENCES public.auction_consortia(id) ON DELETE CASCADE;


--
-- Name: auction_events auction_events_auction_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_events
    ADD CONSTRAINT auction_events_auction_id_fkey FOREIGN KEY (auction_id) REFERENCES public.auction_sessions(id) ON DELETE CASCADE;


--
-- Name: auction_lots auction_lots_auction_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_lots
    ADD CONSTRAINT auction_lots_auction_id_fkey FOREIGN KEY (auction_id) REFERENCES public.auction_sessions(id) ON DELETE CASCADE;


--
-- Name: auction_lots auction_lots_entry_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_lots
    ADD CONSTRAINT auction_lots_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES public.calcutta_entries(id);


--
-- Name: auction_sale_allocations auction_sale_allocations_bidder_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_sale_allocations
    ADD CONSTRAINT auction_sale_allocations_bidder_id_fkey FOREIGN KEY (bidder_id) REFERENCES public.bidders(id);


--
-- Name: auction_sale_allocations auction_sale_allocations_consortium_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_sale_allocations
    ADD CONSTRAINT auction_sale_allocations_consortium_id_fkey FOREIGN KEY (consortium_id) REFERENCES public.auction_consortia(id) ON DELETE SET NULL;


--
-- Name: auction_sale_allocations auction_sale_allocations_sale_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_sale_allocations
    ADD CONSTRAINT auction_sale_allocations_sale_id_fkey FOREIGN KEY (sale_id) REFERENCES public.auction_sales(id) ON DELETE CASCADE;


--
-- Name: auction_sales auction_sales_auction_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_sales
    ADD CONSTRAINT auction_sales_auction_id_fkey FOREIGN KEY (auction_id) REFERENCES public.auction_sessions(id) ON DELETE CASCADE;


--
-- Name: auction_sales auction_sales_lot_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_sales
    ADD CONSTRAINT auction_sales_lot_id_fkey FOREIGN KEY (lot_id) REFERENCES public.auction_lots(id);


--
-- Name: auction_sessions auction_sessions_calcutta_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auction_sessions
    ADD CONSTRAINT auction_sessions_calcutta_id_fkey FOREIGN KEY (calcutta_id) REFERENCES public.calcuttas(id) ON DELETE CASCADE;


--
-- Name: calcutta_calendars cal_cal_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calcutta_calendars
    ADD CONSTRAINT cal_cal_fk FOREIGN KEY (calcutta_id) REFERENCES public.calcuttas(id) ON DELETE CASCADE;


--
-- Name: calendar_slot_candidates cal_can_par_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_slot_candidates
    ADD CONSTRAINT cal_can_par_fk FOREIGN KEY (participant_id) REFERENCES public.calendar_participants(id) ON DELETE CASCADE;


--
-- Name: calendar_slot_candidates cal_can_slt_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_slot_candidates
    ADD CONSTRAINT cal_can_slt_fk FOREIGN KEY (slot_id) REFERENCES public.calendar_slots(id) ON DELETE CASCADE;


--
-- Name: calendar_slot_candidates cal_can_src_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_slot_candidates
    ADD CONSTRAINT cal_can_src_fk FOREIGN KEY (source_slot_id) REFERENCES public.calendar_slots(id) ON DELETE CASCADE;


--
-- Name: calendar_contingent_games cal_con_gam_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_contingent_games
    ADD CONSTRAINT cal_con_gam_fk FOREIGN KEY (game_id) REFERENCES public.calendar_games(id) ON DELETE CASCADE;


--
-- Name: calendar_contingent_games cal_con_prq_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_contingent_games
    ADD CONSTRAINT cal_con_prq_fk FOREIGN KEY (prerequisite_slot_id) REFERENCES public.calendar_slots(id);


--
-- Name: calendar_pool_economics cal_eco_cal_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_pool_economics
    ADD CONSTRAINT cal_eco_cal_fk FOREIGN KEY (calendar_id) REFERENCES public.calcutta_calendars(id) ON DELETE CASCADE;


--
-- Name: calendar_games cal_gam_away_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_games
    ADD CONSTRAINT cal_gam_away_fk FOREIGN KEY (away_participant_id) REFERENCES public.calendar_participants(id);


--
-- Name: calendar_games cal_gam_home_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_games
    ADD CONSTRAINT cal_gam_home_fk FOREIGN KEY (home_participant_id) REFERENCES public.calendar_participants(id);


--
-- Name: calendar_games cal_gam_slt_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_games
    ADD CONSTRAINT cal_gam_slt_fk FOREIGN KEY (slot_id) REFERENCES public.calendar_slots(id) ON DELETE CASCADE;


--
-- Name: calendar_participants cal_par_cal_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_participants
    ADD CONSTRAINT cal_par_cal_fk FOREIGN KEY (calendar_id) REFERENCES public.calcutta_calendars(id) ON DELETE CASCADE;


--
-- Name: calendar_participants cal_par_team_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_participants
    ADD CONSTRAINT cal_par_team_fk FOREIGN KEY (team_id) REFERENCES public.teams(id);


--
-- Name: calendar_projection_candidates cal_pcan_par_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_projection_candidates
    ADD CONSTRAINT cal_pcan_par_fk FOREIGN KEY (participant_id) REFERENCES public.calendar_participants(id) ON DELETE CASCADE;


--
-- Name: calendar_projection_candidates cal_pcan_prj_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_projection_candidates
    ADD CONSTRAINT cal_pcan_prj_fk FOREIGN KEY (projection_id) REFERENCES public.calendar_projection_snapshots(id) ON DELETE CASCADE;


--
-- Name: calendar_projection_snapshots cal_prj_mtm_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_projection_snapshots
    ADD CONSTRAINT cal_prj_mtm_fk FOREIGN KEY (mtm_snapshot_id) REFERENCES public.mtm_snapshot(id);


--
-- Name: calendar_projection_snapshots cal_prj_slt_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_projection_snapshots
    ADD CONSTRAINT cal_prj_slt_fk FOREIGN KEY (slot_id) REFERENCES public.calendar_slots(id) ON DELETE CASCADE;


--
-- Name: calendar_rounds cal_rnd_cal_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_rounds
    ADD CONSTRAINT cal_rnd_cal_fk FOREIGN KEY (calendar_id) REFERENCES public.calcutta_calendars(id) ON DELETE CASCADE;


--
-- Name: calendar_rubric_values cal_rub_cal_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_rubric_values
    ADD CONSTRAINT cal_rub_cal_fk FOREIGN KEY (calendar_id) REFERENCES public.calcutta_calendars(id) ON DELETE CASCADE;


--
-- Name: calendar_series cal_ser_slt_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_series
    ADD CONSTRAINT cal_ser_slt_fk FOREIGN KEY (slot_id) REFERENCES public.calendar_slots(id) ON DELETE CASCADE;


--
-- Name: calendar_slots cal_slt_away_src_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_slots
    ADD CONSTRAINT cal_slt_away_src_fk FOREIGN KEY (away_source_slot_id) REFERENCES public.calendar_slots(id);


--
-- Name: calendar_slots cal_slt_home_src_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_slots
    ADD CONSTRAINT cal_slt_home_src_fk FOREIGN KEY (home_source_slot_id) REFERENCES public.calendar_slots(id);


--
-- Name: calendar_slots cal_slt_rnd_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_slots
    ADD CONSTRAINT cal_slt_rnd_fk FOREIGN KEY (round_id) REFERENCES public.calendar_rounds(id) ON DELETE CASCADE;


--
-- Name: calcutta_entries calcutta_entries_calcutta_id_calcuttas_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calcutta_entries
    ADD CONSTRAINT calcutta_entries_calcutta_id_calcuttas_id_fk FOREIGN KEY (calcutta_id) REFERENCES public.calcuttas(id) ON DELETE CASCADE;


--
-- Name: calcutta_entries calcutta_entries_team_id_teams_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calcutta_entries
    ADD CONSTRAINT calcutta_entries_team_id_teams_id_fk FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;


--
-- Name: calcutta_rules calcutta_rules_calcutta_id_calcuttas_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calcutta_rules
    ADD CONSTRAINT calcutta_rules_calcutta_id_calcuttas_id_fk FOREIGN KEY (calcutta_id) REFERENCES public.calcuttas(id) ON DELETE CASCADE;


--
-- Name: calcuttas calcuttas_season_id_seasons_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calcuttas
    ADD CONSTRAINT calcuttas_season_id_seasons_id_fk FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;


--
-- Name: consortium_memberships consortium_memberships_bidder_id_bidders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consortium_memberships
    ADD CONSTRAINT consortium_memberships_bidder_id_bidders_id_fk FOREIGN KEY (bidder_id) REFERENCES public.bidders(id) ON DELETE CASCADE;


--
-- Name: consortium_memberships consortium_memberships_consortium_id_consortia_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consortium_memberships
    ADD CONSTRAINT consortium_memberships_consortium_id_consortia_id_fk FOREIGN KEY (consortium_id) REFERENCES public.consortia(id) ON DELETE CASCADE;


--
-- Name: event_market_snapshots event_market_snapshots_event_id_events_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_market_snapshots
    ADD CONSTRAINT event_market_snapshots_event_id_events_id_fk FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_projections event_projections_event_id_events_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_projections
    ADD CONSTRAINT event_projections_event_id_events_id_fk FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: events events_away_team_id_teams_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_away_team_id_teams_id_fk FOREIGN KEY (away_team_id) REFERENCES public.teams(id);


--
-- Name: events events_home_team_id_teams_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_home_team_id_teams_id_fk FOREIGN KEY (home_team_id) REFERENCES public.teams(id);


--
-- Name: events events_season_id_seasons_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_season_id_seasons_id_fk FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;


--
-- Name: format_periods format_periods_format_key_competition_formats_key_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.format_periods
    ADD CONSTRAINT format_periods_format_key_competition_formats_key_fk FOREIGN KEY (format_key) REFERENCES public.competition_formats(key) ON DELETE CASCADE;


--
-- Name: historical_calcutta_links historical_calcutta_links_legacy_calcutta_id_calcuttas_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.historical_calcutta_links
    ADD CONSTRAINT historical_calcutta_links_legacy_calcutta_id_calcuttas_id_fk FOREIGN KEY (legacy_calcutta_id) REFERENCES public.calcuttas(id) ON DELETE RESTRICT;


--
-- Name: historical_calcutta_rosters historical_calcutta_rosters_bidder_id_bidders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.historical_calcutta_rosters
    ADD CONSTRAINT historical_calcutta_rosters_bidder_id_bidders_id_fk FOREIGN KEY (bidder_id) REFERENCES public.bidders(id) ON DELETE SET NULL;


--
-- Name: historical_calcutta_rosters historical_calcutta_rosters_consortium_id_consortia_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.historical_calcutta_rosters
    ADD CONSTRAINT historical_calcutta_rosters_consortium_id_consortia_id_fk FOREIGN KEY (consortium_id) REFERENCES public.consortia(id) ON DELETE RESTRICT;


--
-- Name: historical_calcutta_rosters historical_calcutta_rosters_owner_id_normalized_owners_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.historical_calcutta_rosters
    ADD CONSTRAINT historical_calcutta_rosters_owner_id_normalized_owners_id_fk FOREIGN KEY (owner_id) REFERENCES public.normalized_owners(id);


--
-- Name: historical_calcutta_rosters historical_calcutta_rosters_pool_owner_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.historical_calcutta_rosters
    ADD CONSTRAINT historical_calcutta_rosters_pool_owner_fkey FOREIGN KEY (calcutta_id, owner_id) REFERENCES public.normalized_calcutta_owners(calcutta_id, owner_id) ON DELETE CASCADE;


--
-- Name: historical_calcutta_links historical_links_normalized_calcutta_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.historical_calcutta_links
    ADD CONSTRAINT historical_links_normalized_calcutta_fk FOREIGN KEY (normalized_calcutta_id) REFERENCES public.normalized_calcuttas(id) ON DELETE CASCADE;


--
-- Name: historical_calcutta_rosters historical_rosters_calcutta_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.historical_calcutta_rosters
    ADD CONSTRAINT historical_rosters_calcutta_fk FOREIGN KEY (calcutta_id) REFERENCES public.normalized_calcuttas(id) ON DELETE CASCADE;


--
-- Name: import_runs import_runs_season_id_seasons_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_runs
    ADD CONSTRAINT import_runs_season_id_seasons_id_fk FOREIGN KEY (season_id) REFERENCES public.seasons(id);


--
-- Name: listener_sessions listener_sessions_auction_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.listener_sessions
    ADD CONSTRAINT listener_sessions_auction_id_fkey FOREIGN KEY (auction_id) REFERENCES public.auction_sessions(id) ON DELETE CASCADE;


--
-- Name: listener_tickets listener_tickets_auction_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.listener_tickets
    ADD CONSTRAINT listener_tickets_auction_id_fkey FOREIGN KEY (auction_id) REFERENCES public.auction_sessions(id) ON DELETE CASCADE;


--
-- Name: listener_transcript_events listener_transcript_events_listener_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.listener_transcript_events
    ADD CONSTRAINT listener_transcript_events_listener_session_id_fkey FOREIGN KEY (listener_session_id) REFERENCES public.listener_sessions(id) ON DELETE CASCADE;


--
-- Name: mcp_oauth_authorization_codes mcp_oauth_codes_client_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_authorization_codes
    ADD CONSTRAINT mcp_oauth_codes_client_fk FOREIGN KEY (client_id) REFERENCES public.mcp_oauth_clients(client_id) ON DELETE CASCADE;


--
-- Name: mcp_oauth_tokens mcp_oauth_tokens_client_id_mcp_oauth_clients_client_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_tokens
    ADD CONSTRAINT mcp_oauth_tokens_client_id_mcp_oauth_clients_client_id_fk FOREIGN KEY (client_id) REFERENCES public.mcp_oauth_clients(client_id) ON DELETE CASCADE;


--
-- Name: mtm_actuals_request mtm_actuals_request_pool_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_actuals_request
    ADD CONSTRAINT mtm_actuals_request_pool_fk FOREIGN KEY (pool_id) REFERENCES public.calcuttas(id) ON DELETE CASCADE;


--
-- Name: mtm_calibration_metric mtm_cal_metric_snapshot_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_calibration_metric
    ADD CONSTRAINT mtm_cal_metric_snapshot_fk FOREIGN KEY (snapshot_id) REFERENCES public.mtm_snapshot(id) ON DELETE CASCADE;


--
-- Name: mtm_entry_valuation mtm_entry_valuation_entry_id_calcutta_entries_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_entry_valuation
    ADD CONSTRAINT mtm_entry_valuation_entry_id_calcutta_entries_id_fk FOREIGN KEY (entry_id) REFERENCES public.calcutta_entries(id) ON DELETE CASCADE;


--
-- Name: mtm_entry_valuation mtm_entry_valuation_snapshot_id_mtm_snapshot_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_entry_valuation
    ADD CONSTRAINT mtm_entry_valuation_snapshot_id_mtm_snapshot_id_fk FOREIGN KEY (snapshot_id) REFERENCES public.mtm_snapshot(id) ON DELETE CASCADE;


--
-- Name: mtm_game_conditional mtm_game_cond_entry_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_game_conditional
    ADD CONSTRAINT mtm_game_cond_entry_fk FOREIGN KEY (entry_id) REFERENCES public.calcutta_entries(id) ON DELETE CASCADE;


--
-- Name: mtm_game_conditional mtm_game_cond_event_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_game_conditional
    ADD CONSTRAINT mtm_game_cond_event_fk FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: mtm_game_conditional mtm_game_cond_snapshot_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_game_conditional
    ADD CONSTRAINT mtm_game_cond_snapshot_fk FOREIGN KEY (snapshot_id) REFERENCES public.mtm_snapshot(id) ON DELETE CASCADE;


--
-- Name: mtm_job_leases mtm_job_leases_pool_id_calcuttas_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_job_leases
    ADD CONSTRAINT mtm_job_leases_pool_id_calcuttas_id_fk FOREIGN KEY (pool_id) REFERENCES public.calcuttas(id) ON DELETE CASCADE;


--
-- Name: mtm_job_runs mtm_job_runs_pool_id_calcuttas_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_job_runs
    ADD CONSTRAINT mtm_job_runs_pool_id_calcuttas_id_fk FOREIGN KEY (pool_id) REFERENCES public.calcuttas(id) ON DELETE CASCADE;


--
-- Name: mtm_job_runs mtm_job_runs_snapshot_id_mtm_snapshot_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_job_runs
    ADD CONSTRAINT mtm_job_runs_snapshot_id_mtm_snapshot_id_fk FOREIGN KEY (snapshot_id) REFERENCES public.mtm_snapshot(id) ON DELETE SET NULL;


--
-- Name: mtm_canonical_period_selection mtm_period_sel_period_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_canonical_period_selection
    ADD CONSTRAINT mtm_period_sel_period_fk FOREIGN KEY (sport_period_id) REFERENCES public.sport_periods(id) ON DELETE CASCADE;


--
-- Name: mtm_canonical_period_selection mtm_period_sel_pool_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_canonical_period_selection
    ADD CONSTRAINT mtm_period_sel_pool_fk FOREIGN KEY (pool_id) REFERENCES public.calcuttas(id) ON DELETE CASCADE;


--
-- Name: mtm_canonical_period_selection mtm_period_sel_snapshot_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_canonical_period_selection
    ADD CONSTRAINT mtm_period_sel_snapshot_fk FOREIGN KEY (snapshot_id) REFERENCES public.mtm_snapshot(id) ON DELETE RESTRICT;


--
-- Name: mtm_market_quote mtm_quote_event_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_market_quote
    ADD CONSTRAINT mtm_quote_event_fk FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE SET NULL;


--
-- Name: mtm_market_quote mtm_quote_snapshot_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_market_quote
    ADD CONSTRAINT mtm_quote_snapshot_fk FOREIGN KEY (snapshot_id) REFERENCES public.mtm_snapshot(id) ON DELETE CASCADE;


--
-- Name: mtm_snapshot mtm_snapshot_pool_id_calcuttas_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_snapshot
    ADD CONSTRAINT mtm_snapshot_pool_id_calcuttas_id_fk FOREIGN KEY (pool_id) REFERENCES public.calcuttas(id) ON DELETE CASCADE;


--
-- Name: mtm_snapshots mtm_snapshots_entry_id_calcutta_entries_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_snapshots
    ADD CONSTRAINT mtm_snapshots_entry_id_calcutta_entries_id_fk FOREIGN KEY (entry_id) REFERENCES public.calcutta_entries(id) ON DELETE CASCADE;


--
-- Name: mtm_snapshots mtm_snapshots_season_id_seasons_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_snapshots
    ADD CONSTRAINT mtm_snapshots_season_id_seasons_id_fk FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;


--
-- Name: mtm_snapshots mtm_snapshots_team_id_teams_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_snapshots
    ADD CONSTRAINT mtm_snapshots_team_id_teams_id_fk FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;


--
-- Name: mtm_team_projection mtm_team_projection_snapshot_id_mtm_snapshot_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_team_projection
    ADD CONSTRAINT mtm_team_projection_snapshot_id_mtm_snapshot_id_fk FOREIGN KEY (snapshot_id) REFERENCES public.mtm_snapshot(id) ON DELETE CASCADE;


--
-- Name: mtm_valuation_game mtm_val_game_event_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_valuation_game
    ADD CONSTRAINT mtm_val_game_event_fk FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE RESTRICT;


--
-- Name: mtm_valuation_game mtm_val_game_version_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_valuation_game
    ADD CONSTRAINT mtm_val_game_version_fk FOREIGN KEY (version_id) REFERENCES public.mtm_valuation_version(id) ON DELETE CASCADE;


--
-- Name: mtm_valuation_version mtm_val_version_pool_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_valuation_version
    ADD CONSTRAINT mtm_val_version_pool_fk FOREIGN KEY (pool_id) REFERENCES public.calcuttas(id) ON DELETE CASCADE;


--
-- Name: mtm_valuation_version mtm_val_version_provisional_event_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_valuation_version
    ADD CONSTRAINT mtm_val_version_provisional_event_fk FOREIGN KEY (provisional_event_id) REFERENCES public.events(id) ON DELETE RESTRICT;


--
-- Name: mtm_valuation_version mtm_val_version_source_snapshot_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtm_valuation_version
    ADD CONSTRAINT mtm_val_version_source_snapshot_fk FOREIGN KEY (source_snapshot_id) REFERENCES public.mtm_snapshot(id) ON DELETE RESTRICT;


--
-- Name: nfl_games nfl_games_away_team_id_teams_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nfl_games
    ADD CONSTRAINT nfl_games_away_team_id_teams_id_fk FOREIGN KEY (away_team_id) REFERENCES public.teams(id);


--
-- Name: nfl_games nfl_games_home_team_id_teams_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nfl_games
    ADD CONSTRAINT nfl_games_home_team_id_teams_id_fk FOREIGN KEY (home_team_id) REFERENCES public.teams(id);


--
-- Name: nfl_games nfl_games_season_id_seasons_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nfl_games
    ADD CONSTRAINT nfl_games_season_id_seasons_id_fk FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;


--
-- Name: normalized_calcutta_owners normalized_calcutta_owners_calcutta_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_calcutta_owners
    ADD CONSTRAINT normalized_calcutta_owners_calcutta_fk FOREIGN KEY (calcutta_id) REFERENCES public.normalized_calcuttas(id) ON DELETE CASCADE;


--
-- Name: normalized_calcutta_owners normalized_calcutta_owners_owner_id_normalized_owners_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_calcutta_owners
    ADD CONSTRAINT normalized_calcutta_owners_owner_id_normalized_owners_id_fk FOREIGN KEY (owner_id) REFERENCES public.normalized_owners(id);


--
-- Name: normalized_calcuttas normalized_calcuttas_format_key_competition_formats_key_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_calcuttas
    ADD CONSTRAINT normalized_calcuttas_format_key_competition_formats_key_fk FOREIGN KEY (format_key) REFERENCES public.competition_formats(key);


--
-- Name: normalized_entries normalized_entries_calcutta_id_normalized_calcuttas_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_entries
    ADD CONSTRAINT normalized_entries_calcutta_id_normalized_calcuttas_id_fk FOREIGN KEY (calcutta_id) REFERENCES public.normalized_calcuttas(id) ON DELETE CASCADE;


--
-- Name: normalized_entry_teams normalized_entry_teams_entry_id_normalized_entries_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_entry_teams
    ADD CONSTRAINT normalized_entry_teams_entry_id_normalized_entries_id_fk FOREIGN KEY (entry_id) REFERENCES public.normalized_entries(id) ON DELETE CASCADE;


--
-- Name: normalized_entry_teams normalized_entry_teams_team_id_normalized_teams_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_entry_teams
    ADD CONSTRAINT normalized_entry_teams_team_id_normalized_teams_id_fk FOREIGN KEY (team_id) REFERENCES public.normalized_teams(id);


--
-- Name: normalized_expected_entry_results normalized_expected_entry_results_entry_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_expected_entry_results
    ADD CONSTRAINT normalized_expected_entry_results_entry_fk FOREIGN KEY (entry_id) REFERENCES public.normalized_entries(id) ON DELETE CASCADE;


--
-- Name: normalized_expected_owner_results normalized_expected_owner_results_calcutta_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_expected_owner_results
    ADD CONSTRAINT normalized_expected_owner_results_calcutta_fk FOREIGN KEY (calcutta_id) REFERENCES public.normalized_calcuttas(id) ON DELETE CASCADE;


--
-- Name: normalized_expected_owner_results normalized_expected_owner_results_owner_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_expected_owner_results
    ADD CONSTRAINT normalized_expected_owner_results_owner_fk FOREIGN KEY (owner_id) REFERENCES public.normalized_owners(id);


--
-- Name: normalized_positions normalized_positions_entry_id_normalized_entries_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_positions
    ADD CONSTRAINT normalized_positions_entry_id_normalized_entries_id_fk FOREIGN KEY (entry_id) REFERENCES public.normalized_entries(id) ON DELETE CASCADE;


--
-- Name: normalized_positions normalized_positions_owner_id_normalized_owners_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_positions
    ADD CONSTRAINT normalized_positions_owner_id_normalized_owners_id_fk FOREIGN KEY (owner_id) REFERENCES public.normalized_owners(id);


--
-- Name: normalized_scoring_events normalized_scoring_events_entry_id_normalized_entries_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_scoring_events
    ADD CONSTRAINT normalized_scoring_events_entry_id_normalized_entries_id_fk FOREIGN KEY (entry_id) REFERENCES public.normalized_entries(id) ON DELETE CASCADE;


--
-- Name: normalized_scoring_rules normalized_scoring_rules_calcutta_id_normalized_calcuttas_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_scoring_rules
    ADD CONSTRAINT normalized_scoring_rules_calcutta_id_normalized_calcuttas_id_fk FOREIGN KEY (calcutta_id) REFERENCES public.normalized_calcuttas(id) ON DELETE CASCADE;


--
-- Name: normalized_trades normalized_trades_calcutta_id_normalized_calcuttas_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_trades
    ADD CONSTRAINT normalized_trades_calcutta_id_normalized_calcuttas_id_fk FOREIGN KEY (calcutta_id) REFERENCES public.normalized_calcuttas(id) ON DELETE CASCADE;


--
-- Name: normalized_trades normalized_trades_entry_id_normalized_entries_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_trades
    ADD CONSTRAINT normalized_trades_entry_id_normalized_entries_id_fk FOREIGN KEY (entry_id) REFERENCES public.normalized_entries(id);


--
-- Name: normalized_trades normalized_trades_from_owner_id_normalized_owners_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_trades
    ADD CONSTRAINT normalized_trades_from_owner_id_normalized_owners_id_fk FOREIGN KEY (from_owner_id) REFERENCES public.normalized_owners(id);


--
-- Name: normalized_trades normalized_trades_reference_owner_id_normalized_owners_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_trades
    ADD CONSTRAINT normalized_trades_reference_owner_id_normalized_owners_id_fk FOREIGN KEY (reference_owner_id) REFERENCES public.normalized_owners(id);


--
-- Name: normalized_trades normalized_trades_to_owner_id_normalized_owners_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.normalized_trades
    ADD CONSTRAINT normalized_trades_to_owner_id_normalized_owners_id_fk FOREIGN KEY (to_owner_id) REFERENCES public.normalized_owners(id);


--
-- Name: ownership_adjustments ownership_adjustments_season_id_seasons_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ownership_adjustments
    ADD CONSTRAINT ownership_adjustments_season_id_seasons_id_fk FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;


--
-- Name: ownership_adjustments ownership_adjustments_team_id_teams_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ownership_adjustments
    ADD CONSTRAINT ownership_adjustments_team_id_teams_id_fk FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;


--
-- Name: payout_rules payout_rules_calcutta_id_calcuttas_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payout_rules
    ADD CONSTRAINT payout_rules_calcutta_id_calcuttas_id_fk FOREIGN KEY (calcutta_id) REFERENCES public.calcuttas(id) ON DELETE CASCADE;


--
-- Name: positions positions_bidder_id_bidders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.positions
    ADD CONSTRAINT positions_bidder_id_bidders_id_fk FOREIGN KEY (bidder_id) REFERENCES public.bidders(id) ON DELETE CASCADE;


--
-- Name: positions positions_entry_id_calcutta_entries_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.positions
    ADD CONSTRAINT positions_entry_id_calcutta_entries_id_fk FOREIGN KEY (entry_id) REFERENCES public.calcutta_entries(id) ON DELETE CASCADE;


--
-- Name: positions positions_trade_id_trades_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.positions
    ADD CONSTRAINT positions_trade_id_trades_id_fk FOREIGN KEY (trade_id) REFERENCES public.trades(id) ON DELETE CASCADE;


--
-- Name: provider_team_identities provider_team_identities_team_id_teams_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_team_identities
    ADD CONSTRAINT provider_team_identities_team_id_teams_id_fk FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;


--
-- Name: refresh_job_states refresh_job_states_season_id_seasons_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refresh_job_states
    ADD CONSTRAINT refresh_job_states_season_id_seasons_id_fk FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;


--
-- Name: snapshot_metrics snapshot_metrics_calcutta_id_calcuttas_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.snapshot_metrics
    ADD CONSTRAINT snapshot_metrics_calcutta_id_calcuttas_id_fk FOREIGN KEY (calcutta_id) REFERENCES public.calcuttas(id) ON DELETE CASCADE;


--
-- Name: snapshot_metrics snapshot_metrics_entry_id_calcutta_entries_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.snapshot_metrics
    ADD CONSTRAINT snapshot_metrics_entry_id_calcutta_entries_id_fk FOREIGN KEY (entry_id) REFERENCES public.calcutta_entries(id) ON DELETE CASCADE;


--
-- Name: snapshot_metrics snapshot_metrics_period_id_sport_periods_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.snapshot_metrics
    ADD CONSTRAINT snapshot_metrics_period_id_sport_periods_id_fk FOREIGN KEY (period_id) REFERENCES public.sport_periods(id) ON DELETE CASCADE;


--
-- Name: team_period_snapshots team_period_snapshots_entry_id_calcutta_entries_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_period_snapshots
    ADD CONSTRAINT team_period_snapshots_entry_id_calcutta_entries_id_fk FOREIGN KEY (entry_id) REFERENCES public.calcutta_entries(id) ON DELETE CASCADE;


--
-- Name: team_period_snapshots team_period_snapshots_period_id_sport_periods_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_period_snapshots
    ADD CONSTRAINT team_period_snapshots_period_id_sport_periods_id_fk FOREIGN KEY (period_id) REFERENCES public.sport_periods(id) ON DELETE CASCADE;


--
-- Name: team_results team_results_season_id_seasons_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_results
    ADD CONSTRAINT team_results_season_id_seasons_id_fk FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;


--
-- Name: team_results team_results_team_id_teams_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_results
    ADD CONSTRAINT team_results_team_id_teams_id_fk FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;


--
-- Name: team_season_auctions team_season_auctions_season_id_seasons_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_season_auctions
    ADD CONSTRAINT team_season_auctions_season_id_seasons_id_fk FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;


--
-- Name: team_season_auctions team_season_auctions_team_id_teams_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_season_auctions
    ADD CONSTRAINT team_season_auctions_team_id_teams_id_fk FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;


--
-- Name: trades trades_entry_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trades
    ADD CONSTRAINT trades_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES public.calcutta_entries(id) ON DELETE RESTRICT;


--
-- Name: trades trades_from_bidder_id_bidders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trades
    ADD CONSTRAINT trades_from_bidder_id_bidders_id_fk FOREIGN KEY (from_bidder_id) REFERENCES public.bidders(id);


--
-- Name: trades trades_season_id_seasons_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trades
    ADD CONSTRAINT trades_season_id_seasons_id_fk FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;


--
-- Name: trades trades_team_id_teams_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trades
    ADD CONSTRAINT trades_team_id_teams_id_fk FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;


--
-- Name: trades trades_to_bidder_id_bidders_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trades
    ADD CONSTRAINT trades_to_bidder_id_bidders_id_fk FOREIGN KEY (to_bidder_id) REFERENCES public.bidders(id);


--
-- PostgreSQL database dump complete
--

\unrestrict 8a55xWfR7UEIAfKfSnSHyga465dcnHdz64lXNhlLqv3j7g1zcRCail8M8d0Cwfx

