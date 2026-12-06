-- 0089c (release-v1 instances: Dart, Teign): the remaining slow spills RPCs.
--
-- After 0089b the Dart instance still logged 500s (statement timeout) from public_spills_problems
-- (117 in 24 h), public_spills_problem_for_asset, the board, works, repeat offenders and map pins.
--  1. dry_spill_summary: was a GROUP BY over classify_spills, which also looks up river flow for
--     every spill and sorts all of them (~2.1 s all years on the Dart). Now classifies inline with
--     only what the counts need (one rainfall lookup per gauge-day): ~0.12 s. The 4-argument
--     overload calls the 5-argument one with no org filter, as before.
--  2. Latest live reading per overflow by one index probe each (edm_snapshots_asset_captured_idx,
--     LATERAL ... LIMIT 1) instead of DISTINCT ON over every reading of the org, in
--     public_spills_problems, public_spill_pins, public_assets and public_area_assets
--     (same change 0089b made in public_spills_board). Rest of each body unchanged.
-- Checked on the Dart instance inside a rolled-back transaction, identical rows for every function
-- touched or calling one (problems compared without feed_hours, which depends on now()):
--   public_spills_problems 6,258 -> 387 ms; repeat_offenders 843 -> 427 ms; spill_pins 251 -> 32 ms;
--   board (all years) 1,244 -> 531 ms; league 122 ms; dry_spills 44 ms; assets / area_assets 5 ms.

create or replace function public.dry_spill_summary(p_window integer, p_threshold numeric, p_year integer, p_min_minutes integer, p_org uuid)
 returns table(asset_id uuid, asset_name text, system_name text, dry integer, wet integer, unknown integer, total integer)
 language sql stable
as $function$
  with ev as (
    select e.asset_id, a.rainfall_station_id as sid, e.event_start::date as d
    from spill_events e
    join sewage_assets a on a.id = e.asset_id
    where (p_org is null or a.organisation_id = p_org)
      and (p_year is null or extract(year from e.event_start) = p_year)
      and (p_min_minutes <= 0 or e.duration_minutes is null or e.duration_minutes >= p_min_minutes)
  ),
  rw as (
    select k.sid, k.d, x.wet, x.ndays
    from (select distinct sid, d from ev where sid is not null) k
    cross join lateral (
      select bool_or(coalesce(r.rainfall_mm, 0) > p_threshold) as wet, count(distinct r.reading_date) as ndays
      from rainfall_readings r
      where r.station_id = k.sid and r.reading_date between k.d - p_window and k.d) x
  ),
  cls as (
    select ev.asset_id,
      case when rw.wet then 'wet' when rw.ndays = p_window + 1 then 'dry' else 'unknown' end as wc
    from ev left join rw on rw.sid = ev.sid and rw.d = ev.d
  )
  select c.asset_id, a.asset_name, sys.name,
         count(*) filter (where c.wc = 'dry')::int,
         count(*) filter (where c.wc = 'wet')::int,
         count(*) filter (where c.wc = 'unknown')::int,
         count(*)::int
  from cls c
  join sewage_assets a on a.id = c.asset_id
  left join sewage_systems sys on sys.id = a.sewage_system_id
  group by c.asset_id, a.asset_name, sys.name
  order by count(*) filter (where c.wc = 'dry') desc, count(*) desc;
$function$;

create or replace function public.dry_spill_summary(p_window integer default 1, p_threshold numeric default 0.25, p_year integer default null::integer, p_min_minutes integer default 0)
 returns table(asset_id uuid, asset_name text, system_name text, dry integer, wet integer, unknown integer, total integer)
 language sql stable
as $function$
  select * from dry_spill_summary(p_window, p_threshold, p_year, p_min_minutes, null::uuid);
$function$;

CREATE OR REPLACE FUNCTION public.public_assets()
 RETURNS TABLE(id uuid, name text, asset_type text, system_id uuid, system_name text, lat double precision, lng double precision, status integer, latest_spills numeric, latest_year integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with latest_snap as (
    select a.id as asset_id, s.status
    from sewage_assets a
    cross join lateral (select x.status from edm_snapshots x
      where x.asset_id = a.id and x.organisation_id = (select public_org())
      order by x.captured_at desc limit 1) s
    where a.organisation_id = (select public_org())
  ),
  latest_ann as (
    select distinct on (asset_id) asset_id, year, spill_count from edm_annual_stats
    where organisation_id = (select public_org()) and asset_id is not null
    order by asset_id, year desc
  )
  select a.id, a.asset_name, a.asset_type::text, a.sewage_system_id, sy.name,
         a.latitude, a.longitude, ls.status, la.spill_count, la.year
  from sewage_assets a
  left join sewage_systems sy on sy.id = a.sewage_system_id
  left join latest_snap ls on ls.asset_id = a.id
  left join latest_ann la on la.asset_id = a.id
  where a.organisation_id = (select public_org())
  order by a.asset_name;
$function$
;

CREATE OR REPLACE FUNCTION public.public_area_assets(p_org uuid, p_ids uuid[])
 RETURNS TABLE(id uuid, name text, asset_type text, lat double precision, lng double precision, status integer, latest_spills numeric, latest_year integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with latest_snap as (
    select a.id as asset_id, s.status
    from sewage_assets a
    cross join lateral (select x.status from edm_snapshots x
      where x.asset_id = a.id and x.organisation_id = p_org
      order by x.captured_at desc limit 1) s
    where a.organisation_id = p_org
  ),
  latest_ann as (
    select distinct on (asset_id) asset_id, year, spill_count from edm_annual_stats
    where organisation_id = p_org and asset_id is not null order by asset_id, year desc
  )
  select a.id, a.asset_name, a.asset_type::text, a.latitude, a.longitude, ls.status, la.spill_count, la.year
  from sewage_assets a
  left join latest_snap ls on ls.asset_id = a.id
  left join latest_ann la on la.asset_id = a.id
  where a.organisation_id = p_org and a.parish_id = any(p_ids)
  order by a.asset_name;
$function$
;

CREATE OR REPLACE FUNCTION public.public_spill_pins(p_org uuid)
 RETURNS TABLE(asset_id uuid, asset_name text, lat double precision, lng double precision, status integer, status_start timestamp with time zone, latest_event_start timestamp with time zone, latest_event_end timestamp with time zone, last_updated timestamp with time zone, last_spill_end timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with org as (select p_org as id),
  snap as (
    select a.id as asset_id, s.status, s.status_start, s.latest_event_start, s.latest_event_end, s.lu
    from sewage_assets a
    cross join lateral (select x.status, x.status_start, x.latest_event_start, x.latest_event_end,
             coalesce(x.last_updated, x.captured_at) lu
      from edm_snapshots x where x.asset_id = a.id and x.organisation_id = (select id from org)
      order by x.captured_at desc limit 1) s
    where a.organisation_id = (select id from org)
  ),
  last_real as (
    select e.asset_id, max(e.event_end) as last_spill_end
    from spill_events e join sewage_assets a on a.id = e.asset_id
    where a.organisation_id = (select id from org)
      and e.event_end is not null and (e.duration_minutes is null or e.duration_minutes >= 15)
    group by e.asset_id
  )
  select a.id, a.asset_name, a.latitude, a.longitude,
         s.status, s.status_start, s.latest_event_start, s.latest_event_end, s.lu,
         lr.last_spill_end
  from sewage_assets a
  join snap s on s.asset_id = a.id
  left join last_real lr on lr.asset_id = a.id
  where a.organisation_id = (select id from org)
    and a.latitude is not null and a.longitude is not null;
$function$
;

CREATE OR REPLACE FUNCTION public.public_spills_problems(p_org uuid)
 RETURNS TABLE(asset_id uuid, asset_name text, asset_code text, asset_type text, system_id uuid, system_name text, total_spills integer, hours_lfy integer, dry integer, pre_stw integer, feed_hours numeric, w_freq integer, w_long integer, w_dry integer, w_prestw integer, w_feed integer, weight integer, has_action boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with org as (select p_org as id),
  lfy as (select public_spills_latest_full_year(p_org) as y),
  base as (
    select a.id, a.asset_name, a.asset_unique_id, a.asset_type::text as atype, a.sewage_system_id, a.edm_enabled
    from sewage_assets a where a.organisation_id = (select id from org)
  ),
  spills as (
    select e.asset_id,
      count(*) filter (where e.duration_minutes is null or e.duration_minutes >= 15)::int as total,
      round(sum(coalesce(e.duration_minutes, 0)) filter (
        where extract(year from e.event_start) = (select y from lfy) and (e.duration_minutes is null or e.duration_minutes >= 15)
      ) / 60.0)::int as hours_lfy
    from spill_events e where e.organisation_id = (select id from org) group by e.asset_id
  ),
  ds as (select asset_id, dry from dry_spill_summary(1, 0.25, null, 15, p_org)),
  works_days as (
    select a.sewage_system_id as sys, e.event_start::date as day
    from spill_events e join sewage_assets a on a.id = e.asset_id
    where a.organisation_id = (select id from org) and a.asset_type in ('sewage_treatment_works', 'storm_tank')
      and (e.duration_minutes is null or e.duration_minutes >= 15)
    group by a.sewage_system_id, e.event_start::date
  ),
  up as (
    select e.asset_id, a.sewage_system_id as sys, e.event_start::date as day
    from spill_events e join sewage_assets a on a.id = e.asset_id
    where a.organisation_id = (select id from org) and a.asset_type in ('combined_sewer_overflow', 'pumping_station')
      and a.asset_name !~ '(^| )STW[_ ]'
      and (e.duration_minutes is null or e.duration_minutes >= 15)
  ),
  pre as (
    select up.asset_id, count(*) filter (where wd.day is null)::int as pre_stw
    from up left join works_days wd on wd.sys = up.sys and wd.day = up.day group by up.asset_id
  ),
  snap as (
    select a.id as asset_id, s.lu
    from sewage_assets a
    cross join lateral (select coalesce(x.last_updated, x.captured_at) as lu
      from edm_snapshots x where x.asset_id = a.id and x.organisation_id = (select id from org)
      order by x.captured_at desc limit 1) s
    where a.organisation_id = (select id from org)
  ),
  metrics as (
    select b.id, b.asset_name, b.asset_unique_id, b.atype, b.sewage_system_id, b.edm_enabled,
      coalesce(s.total, 0) as total, coalesce(s.hours_lfy, 0) as hours_lfy,
      coalesce(ds.dry, 0) as dry, coalesce(pre.pre_stw, 0) as pre_stw,
      case when snap.lu is null then null else round(extract(epoch from (now() - snap.lu)) / 3600.0, 1) end as feed_hours,
      exists (
        select 1 from winep_actions w
        where (w.asset_id = b.id or exists (select 1 from winep_asset_links l where l.winep_action_id = w.id and l.asset_id = b.id))
          and (w.completion_date is null or w.completion_date >= current_date)
      ) as has_action
    from base b
    left join spills s on s.asset_id = b.id
    left join ds on ds.asset_id = b.id
    left join pre on pre.asset_id = b.id
    left join snap on snap.asset_id = b.id
  ),
  flags as (
    select m.*,
      case when m.total >= 800 then 5 when m.total >= 400 then 4 else 0 end as w_freq,
      case when m.hours_lfy >= 900 then 5 when m.hours_lfy >= 500 then 4 else 0 end as w_long,
      case when m.dry >= 15 then 5 when m.dry >= 5 then 3 else 0 end as w_dry,
      case when m.pre_stw >= 12 then 5 when m.pre_stw >= 4 then 3 else 0 end as w_prestw,
      case when m.edm_enabled and (m.feed_hours is null or m.feed_hours >= 12) then 2 else 0 end as w_feed
    from metrics m
  )
  select f.id, f.asset_name, f.asset_unique_id, f.atype, f.sewage_system_id, sy.name,
    f.total, f.hours_lfy, f.dry, f.pre_stw, f.feed_hours,
    f.w_freq, f.w_long, f.w_dry, f.w_prestw, f.w_feed,
    (f.w_freq + f.w_long + f.w_dry + f.w_prestw + f.w_feed) as weight, f.has_action
  from flags f left join sewage_systems sy on sy.id = f.sewage_system_id
  order by (f.w_freq + f.w_long + f.w_dry + f.w_prestw + f.w_feed) desc, f.total desc;
$function$
;
