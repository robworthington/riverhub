-- 0153: spill-record guards + database-side data checks (data checks plan, Phase 1).
--
-- 1. Guard trigger on spill_events:
--    a. An end before the start is impossible; store it as unknown (null) instead. One such record came
--       in from the EA start/stop data (UUP01926, 30 Mar 2025, the hour the clocks went forward).
--    b. A live-feed spill that has already closed must not be stretched by more than a day. On 8 Dec
--       2026 Anglian's feed briefly paired AWS01368's 2024 spill start with the end of a new spill, and
--       the hourly upsert turned a four-day spill in March 2024 into a 1,008-day one. Small corrections
--       (minutes or hours, e.g. a real end replacing our last-seen estimate) still go through, and
--       official start/stop imports (other sources) are never blocked.
-- 2. Repair the two records above.
-- 3. run_data_checks(): cheap database-side checks the daily data-check cron runs (service role only).

-- ---------- 1. guard ----------
create or replace function public.spill_events_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.event_end is not null and new.event_end < new.event_start then
    new.event_end := null;
  end if;
  if tg_op = 'UPDATE'
     and old.source = 'sww-edm-feed' and new.source = 'sww-edm-feed'
     and old.event_end is not null and not old.ongoing and not new.ongoing
     and new.event_end > old.event_end + interval '1 day' then
    new.event_end := old.event_end;
  end if;
  return new;
end $$;

drop trigger if exists spill_events_guard on public.spill_events;
create trigger spill_events_guard
  before insert or update on public.spill_events
  for each row execute function public.spill_events_guard();

-- ---------- 2. repairs ----------
-- AWS01368 (Thornby SP, Anglian): the feed's own end for this spill, seen hourly 30 Nov–8 Dec.
update spill_events
   set event_end = '2024-03-08 09:05:34+00', updated_at = now()
 where outlet_id = 'AWS01368' and source = 'sww-edm-feed'
   and event_start = '2024-03-04 03:32:04+00'
   and event_end = '2026-12-07 13:52:17+00';

-- Any end-before-start record (the guard nulls the end).
update spill_events set event_end = null, updated_at = now() where event_end < event_start;

-- ---------- 3. checks ----------
create or replace function public.run_data_checks()
returns table (name text, severity text, ok boolean, detail text)
language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
  v_detail text;
begin
  -- Newest snapshot per river with live EDM outlets (one index probe per outlet).
  create temp table if not exists _dc_feed (org uuid, slug text, company text, newest timestamptz) on commit drop;
  truncate _dc_feed;
  insert into _dc_feed
  select o.id, o.river_slug, coalesce(o.company_name, '?'),
         (select max(l.captured_at)
            from sewage_assets a
            cross join lateral (select s.captured_at from edm_snapshots s
                                 where s.asset_id = a.id order by s.captured_at desc limit 1) l
           where a.organisation_id = o.id and a.edm_enabled and a.asset_unique_id is not null)
    from organisations o
   where exists (select 1 from sewage_assets a
                  where a.organisation_id = o.id and a.edm_enabled and a.asset_unique_id is not null);

  -- A1: every company's feed is arriving.
  select count(*), string_agg(format('%s (%sh)', company, round(extract(epoch from now() - newest) / 3600)), ', ')
    into v_n, v_detail
    from (select company, max(newest) newest from _dc_feed group by company) c
   where newest is null or newest < now() - interval '3 hours';
  return query select 'live feed: every company updated in the last 3 hours'::text, 'fail'::text, v_n = 0,
    case when v_n = 0 then format('%s companies fresh', (select count(distinct company) from _dc_feed))
         else format('%s stale: %s', v_n, v_detail) end;

  -- A2: every river's outlets are arriving (catches one river failing inside a fresh company feed).
  select count(*), string_agg(slug, ', ' order by slug)
    into v_n, v_detail
    from _dc_feed where newest is null or newest < now() - interval '3 hours';
  return query select 'live feed: every river updated in the last 3 hours'::text, 'fail'::text, v_n = 0,
    case when v_n = 0 then format('%s rivers fresh', (select count(*) from _dc_feed))
         else format('%s stale: %s', v_n, left(v_detail, 400)) end;

  -- F1: rainfall/flow sync is landing for every live river.
  select count(*), string_agg(river_slug, ', ' order by river_slug)
    into v_n, v_detail
    from organisations where live and (ea_synced_at is null or ea_synced_at < now() - interval '3 hours');
  return query select 'rainfall: every live river synced in the last 3 hours'::text, 'fail'::text, v_n = 0,
    case when v_n = 0 then 'all live rivers fresh' else format('%s stale: %s', v_n, left(v_detail, 400)) end;

  -- B1 (open rows): no spill can start in the future.
  select count(*) into v_n from spill_events
   where ongoing and event_end is null and event_start > now() + interval '1 hour';
  return query select 'spills: no open spill starts in the future'::text, 'fail'::text, v_n = 0,
    case when v_n = 0 then 'none' else format('%s open spill(s) start in the future', v_n) end;

  -- A5: spills open for more than 14 days, for a person to confirm against the company map.
  select count(*) into v_n from spill_events
   where ongoing and event_end is null and event_start < now() - interval '14 days';
  select string_agg(format('%s %sd', outlet_id, extract(day from now() - event_start)), ', ')
    into v_detail
    from (select outlet_id, event_start from spill_events
           where ongoing and event_end is null and event_start < now() - interval '14 days'
           order by event_start limit 20) x;
  return query select 'spills: open for more than 14 days (check they are real)'::text, 'warn'::text, true,
    case when v_n = 0 then 'none' else format('%s: %s', v_n, v_detail) end;
end $$;

revoke all on function public.run_data_checks() from public, anon, authenticated;
grant execute on function public.run_data_checks() to service_role;
