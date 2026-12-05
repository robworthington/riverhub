-- 0089b (release-v1 instances: Dart, Teign): make the spills board fast enough to answer.
--
-- On the Dart instance public_spills_board(p_year) took ~5 s for 51 overflows, over the anon role's
-- statement timeout, so ~70% of board calls returned 500 (135 of 193 on 5 Dec 2026). Two parts:
--  1. latest_snap: DISTINCT ON over every reading of the org (~200k edm_snapshots rows, ~2.8 s).
--     Now one index probe per overflow (edm_snapshots_asset_captured_idx), via LATERAL ... LIMIT 1.
--  2. dry_spill_summary -> classify_spills (~2.2 s): the instance still had the pre-0118 version
--     (three rainfall lookups and a flow lookup per spill). Ported national's 0120 body unchanged:
--     a separate branch for one overflow (index) and one rainfall lookup per gauge-day, one flow
--     lookup per day.
-- Checked on the Dart instance inside a rolled-back transaction: board 2025 ~5,000 -> 331 ms,
-- all years -> 1,244 ms; identical rows for the board (2025 and all years) and for all 149,772
-- classified spills.
-- Numbered 0089b so it never collides with main's numbering (main is national, 0091+).

create or replace function public.classify_spills(p_window integer, p_threshold numeric, p_asset uuid, p_year integer, p_org uuid)
 returns table(spill_event_id uuid, asset_id uuid, asset_name text, system_name text, event_start timestamp with time zone, event_end timestamp with time zone, ongoing boolean, duration_minutes integer, weather_class text, max_rain numeric, flow_m3s numeric)
 language sql stable
as $function$
  with ev as (
    select e.id, e.asset_id, a.asset_name, sys.name as system_name,
           e.event_start, e.event_end, e.ongoing, e.duration_minutes,
           a.rainfall_station_id as sid, e.event_start::date as d
    from spill_events e
    join sewage_assets a on a.id = e.asset_id
    left join sewage_systems sys on sys.id = a.sewage_system_id
    where p_asset is not null and e.asset_id = p_asset
      and (p_year is null or extract(year from e.event_start) = p_year)
      and (p_org is null or a.organisation_id = p_org)
    union all
    select e.id, e.asset_id, a.asset_name, sys.name as system_name,
           e.event_start, e.event_end, e.ongoing, e.duration_minutes,
           a.rainfall_station_id as sid, e.event_start::date as d
    from spill_events e
    join sewage_assets a on a.id = e.asset_id
    left join sewage_systems sys on sys.id = a.sewage_system_id
    where p_asset is null
      and (p_year is null or extract(year from e.event_start) = p_year)
      and (p_org is null or a.organisation_id = p_org)
  ),
  rw as (
    select k.sid, k.d, x.wet, x.ndays, x.max_rain
    from (select distinct sid, d from ev where sid is not null) k
    cross join lateral (
      select bool_or(coalesce(r.rainfall_mm, 0) > p_threshold) as wet,
             count(distinct r.reading_date) as ndays, max(r.rainfall_mm) as max_rain
      from rainfall_readings r
      where r.station_id = k.sid and r.reading_date between k.d - p_window and k.d) x
  ),
  fl as (
    select k.d, (select fr.flow_m3s from flow_readings fr where fr.reading_date = k.d limit 1) as flow_m3s
    from (select distinct d from ev) k
  )
  select ev.id, ev.asset_id, ev.asset_name, ev.system_name,
    ev.event_start, ev.event_end, ev.ongoing, ev.duration_minutes,
    case when rw.wet then 'wet' when rw.ndays = p_window + 1 then 'dry' else 'unknown' end,
    rw.max_rain, fl.flow_m3s
  from ev
  left join rw on rw.sid = ev.sid and rw.d = ev.d
  left join fl on fl.d = ev.d
  order by ev.event_start desc;
$function$;

create or replace function public.classify_spills(p_window integer default 1, p_threshold numeric default 0.25, p_asset uuid default null::uuid, p_year integer default null::integer)
 returns table(spill_event_id uuid, asset_id uuid, asset_name text, system_name text, event_start timestamp with time zone, event_end timestamp with time zone, ongoing boolean, duration_minutes integer, weather_class text, max_rain numeric, flow_m3s numeric)
 language sql stable
as $function$
  with ev as (
    select e.id, e.asset_id, a.asset_name, sys.name as system_name,
           e.event_start, e.event_end, e.ongoing, e.duration_minutes,
           a.rainfall_station_id as sid, e.event_start::date as d
    from spill_events e
    join sewage_assets a on a.id = e.asset_id
    left join sewage_systems sys on sys.id = a.sewage_system_id
    where p_asset is not null and e.asset_id = p_asset
      and (p_year is null or extract(year from e.event_start) = p_year)
    union all
    select e.id, e.asset_id, a.asset_name, sys.name as system_name,
           e.event_start, e.event_end, e.ongoing, e.duration_minutes,
           a.rainfall_station_id as sid, e.event_start::date as d
    from spill_events e
    join sewage_assets a on a.id = e.asset_id
    left join sewage_systems sys on sys.id = a.sewage_system_id
    where p_asset is null
      and (p_year is null or extract(year from e.event_start) = p_year)
  ),
  rw as (
    select k.sid, k.d, x.wet, x.ndays, x.max_rain
    from (select distinct sid, d from ev where sid is not null) k
    cross join lateral (
      select bool_or(coalesce(r.rainfall_mm, 0) > p_threshold) as wet,
             count(distinct r.reading_date) as ndays, max(r.rainfall_mm) as max_rain
      from rainfall_readings r
      where r.station_id = k.sid and r.reading_date between k.d - p_window and k.d) x
  ),
  fl as (
    select k.d, (select fr.flow_m3s from flow_readings fr where fr.reading_date = k.d limit 1) as flow_m3s
    from (select distinct d from ev) k
  )
  select ev.id, ev.asset_id, ev.asset_name, ev.system_name,
    ev.event_start, ev.event_end, ev.ongoing, ev.duration_minutes,
    case when rw.wet then 'wet' when rw.ndays = p_window + 1 then 'dry' else 'unknown' end,
    rw.max_rain, fl.flow_m3s
  from ev
  left join rw on rw.sid = ev.sid and rw.d = ev.d
  left join fl on fl.d = ev.d
  order by ev.event_start desc;
$function$;

create or replace function public.public_spills_board(p_org uuid, p_year integer)
 returns table(asset_id uuid, asset_name text, asset_code text, asset_type text, system_id uuid, system_name text, status integer, status_start timestamp with time zone, latest_event_start timestamp with time zone, latest_event_end timestamp with time zone, last_updated timestamp with time zone, dry integer, wet integer, total integer, pre_stw integer, last_spill_end timestamp with time zone, counted integer)
 language sql stable security definer
 set search_path to 'public'
as $function$
  with org as (select p_org as id),
  -- latest reading per overflow straight from edm_snapshots_asset_captured_idx (was: distinct on over
  -- every reading of the org, ~2.8 s on ~200k rows)
  latest_snap as (
    select a.id as asset_id, s.status, s.status_start, s.latest_event_start, s.latest_event_end, s.captured_at as last_updated
    from sewage_assets a
    cross join lateral (
      select x.status, x.status_start, x.latest_event_start, x.latest_event_end, x.captured_at
      from edm_snapshots x where x.asset_id = a.id and x.organisation_id = (select id from org)
      order by x.captured_at desc limit 1) s
    where a.organisation_id = (select id from org)
  ),
  ds as (select asset_id, dry, wet, total from dry_spill_summary(1, 0.25, p_year, 15, p_org)),
  works_days as (
    select a.sewage_system_id as sys, e.event_start::date as day
    from spill_events e join sewage_assets a on a.id = e.asset_id
    where a.organisation_id = (select id from org) and a.asset_type in ('sewage_treatment_works', 'storm_tank')
      and (e.duration_minutes is null or e.duration_minutes >= 15)
      and (p_year is null or (e.event_start >= make_date(p_year, 1, 1) and e.event_start < make_date(p_year + 1, 1, 1)))
    group by a.sewage_system_id, e.event_start::date
  ),
  up as (
    select e.asset_id, a.sewage_system_id as sys, e.event_start::date as day
    from spill_events e join sewage_assets a on a.id = e.asset_id
    where a.organisation_id = (select id from org) and a.asset_type in ('combined_sewer_overflow', 'pumping_station')
      and (e.duration_minutes is null or e.duration_minutes >= 15)
      and (p_year is null or (e.event_start >= make_date(p_year, 1, 1) and e.event_start < make_date(p_year + 1, 1, 1)))
  ),
  pre as (select up.asset_id, count(*) filter (where wd.day is null)::int as pre_stw from up left join works_days wd on wd.sys = up.sys and wd.day = up.day group by up.asset_id),
  last_real as (
    select e.asset_id, max(e.event_end) as last_spill_end
    from spill_events e join sewage_assets a on a.id = e.asset_id
    where a.organisation_id = (select id from org)
      and e.event_end is not null and (e.duration_minutes is null or e.duration_minutes >= 15)
    group by e.asset_id
  )
  select a.id, a.asset_name, a.asset_unique_id, a.asset_type::text, a.sewage_system_id, sy.name,
         ls.status, ls.status_start, ls.latest_event_start, ls.latest_event_end, ls.last_updated,
         coalesce(ds.dry, 0), coalesce(ds.wet, 0), coalesce(ds.total, 0), coalesce(pre.pre_stw, 0),
         lr.last_spill_end,
         case when p_year is null then ea_counted_spills_total(a.id) else ea_counted_spills(a.id, p_year) end
  from sewage_assets a
  left join sewage_systems sy on sy.id = a.sewage_system_id
  left join latest_snap ls on ls.asset_id = a.id
  left join ds on ds.asset_id = a.id
  left join pre on pre.asset_id = a.id
  left join last_real lr on lr.asset_id = a.id
  where a.organisation_id = (select id from org) and (ls.asset_id is not null or ds.asset_id is not null)
  order by a.asset_name;
$function$;
