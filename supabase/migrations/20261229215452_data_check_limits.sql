-- 20261229215452_data_check_limits
-- Two data checks that failed on 29 Dec 2026 without anything being wrong with the data.
--   1. Rainfall: each river now refreshes every 6 hours (PR #192), but the check still expected 3. Now 9.
--   2. run_dry_spill_checks() took 7.4 s against the API's 8 s limit. Its slowest part, the share of recent
--      spills that can't be classified, moves to run_dry_spill_class_check() and counts by day; the data-check
--      cron calls both. All three also get their own 60 s limit, as the national rollups have (0091).

create or replace function public.run_data_checks()
returns table (name text, severity text, ok boolean, detail text)
language plpgsql security definer set search_path = public set statement_timeout = '60s' as $$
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
    from organisations where live and (ea_synced_at is null or ea_synced_at < now() - interval '9 hours');
  return query select 'rainfall: every live river synced in the last 9 hours'::text, 'fail'::text, v_n = 0,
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

create or replace function public.run_dry_spill_checks()
returns table (name text, severity text, ok boolean, detail text)
language plpgsql security definer set search_path = public, extensions set statement_timeout = '60s' as $$
declare
  v_n integer;
  v_m integer;
  v_detail text;
begin
  -- Rain gauges reporting (E3)
  select count(*), string_agg(format('%s (%s)', slug, coalesce(to_char(latest, 'DD Mon'), 'none')), ', ' order by latest nulls first)
    into v_n, v_detail
    from (select o.river_slug slug, max(l.d) latest
            from organisations o
            left join rainfall_stations s on s.organisation_id = o.id and s.ea_enabled
            left join lateral (select r.reading_date d from rainfall_readings r
                                where r.station_id = s.id order by r.reading_date desc limit 1) l on true
           where o.live
           group by o.river_slug) x
   where latest is null or latest < current_date - 10;
  return query select 'dry spills: every live river has rain data from the last 10 days'::text, 'warn'::text, v_n = 0,
    case when v_n = 0 then 'all live rivers have recent rain readings'
         else format('%s river(s) with no rain reading since: %s', v_n, left(v_detail, 600)) end;

  -- Spilling overflows with no gauge (E1b)
  select count(*), count(distinct a.organisation_id) into v_n, v_m
    from sewage_assets a join organisations o on o.id = a.organisation_id and o.live
   where a.rainfall_station_id is null
     and exists (select 1 from spill_events e where e.asset_id = a.id and e.event_start >= current_date - 90);
  return query select 'dry spills: every overflow that spills has a rain gauge'::text, 'warn'::text, v_n = 0,
    case when v_n = 0 then 'all spilling overflows have a gauge'
         else format('%s overflow(s) on %s river(s) spilled in the last 90 days with no gauge (always unknown)', v_n, v_m) end;

  -- Distant gauges (E1c)
  select count(*) into v_n
    from sewage_assets a
    join organisations o on o.id = a.organisation_id and o.live
    join rainfall_stations s on s.id = a.rainfall_station_id
   where a.latitude is not null and s.latitude is not null
     and ST_DWithin(ST_SetSRID(ST_MakePoint(a.longitude, a.latitude), 4326)::geography,
                    ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326)::geography, 25000) is false;
  return query select 'dry spills: overflows within 25 km of their rain gauge'::text, 'warn'::text, v_n = 0,
    case when v_n = 0 then 'all gauges within 25 km'
         else format('%s overflow(s) more than 25 km from their gauge (median is about 5 km)', v_n) end;
end $$;

create or replace function public.run_dry_spill_class_check()
returns table (name text, severity text, ok boolean, detail text)
language plpgsql security definer set search_path = public, extensions set statement_timeout = '60s' as $$
declare
  v_n integer;
  v_m integer;
  v_detail text;
begin
  with ev as materialized (
    select a.organisation_id org, a.rainfall_station_id sid, l.d, l.n
      from organisations o
      join sewage_assets a on a.organisation_id = o.id
      cross join lateral (
        select e.event_start::date d, count(*) n from spill_events e
         where e.asset_id = a.id and e.event_start >= current_date - 37 and e.event_start < current_date - 7
         group by 1) l
     where o.live),
  k as (select distinct sid, d from ev where sid is not null),
  cov as (select k.sid, k.d, x.wet, x.nd
            from k cross join lateral (
              select bool_or(coalesce(r.rainfall_mm, 0) > 0.25) wet, count(distinct r.reading_date) nd
                from rainfall_readings r where r.station_id = k.sid and r.reading_date between k.d - 1 and k.d) x),
  per as (select o.river_slug slug, sum(ev.n) n,
                 coalesce(sum(ev.n) filter (where ev.sid is null or (not coalesce(cov.wet, false) and coalesce(cov.nd, 0) < 2)), 0) unk
            from ev join organisations o on o.id = ev.org
            left join cov on cov.sid = ev.sid and cov.d = ev.d
           group by 1)
  select coalesce(sum(unk), 0)::int, coalesce(sum(n), 0)::int,
         string_agg(format('%s %s%%', slug, round(100.0 * unk / n)), ', ' order by unk::numeric / n desc)
           filter (where n >= 20 and unk > 0.2 * n)
    into v_n, v_m, v_detail
    from per;
  return query select 'dry spills: recent spills that can''t be classified dry or wet'::text, 'warn'::text,
    v_detail is null,
    format('%s of %s spills 8-37 days ago are unknown (%s%%)%s', v_n, v_m,
           case when v_m > 0 then round(100.0 * v_n / v_m, 1) else 0 end,
           case when v_detail is null then '' else '. Rivers over 20%: ' || left(v_detail, 600) end);
end $$;
revoke all on function public.run_dry_spill_class_check() from public, anon, authenticated;
grant execute on function public.run_dry_spill_class_check() to service_role;
