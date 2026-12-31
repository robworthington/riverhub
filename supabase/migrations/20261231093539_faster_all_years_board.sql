-- The all-years board (the spills map and the daily data check) took over 3 s on several rivers even
-- with everything in memory. Its rain and works-day joins were between temporary results the planner
-- cannot size, so it compared row by row. Look the rain up per overflow and day through its index, and
-- find works days in one pass. Same rows as before.
create or replace function public.public_spills_board(p_org uuid, p_year integer)
 returns table(asset_id uuid, asset_name text, asset_code text, asset_type text, system_id uuid, system_name text, status integer, status_start timestamp with time zone, latest_event_start timestamp with time zone, latest_event_end timestamp with time zone, last_updated timestamp with time zone, dry integer, wet integer, total integer, pre_stw integer, last_spill_end timestamp with time zone, counted integer)
 language sql stable security definer set search_path to 'public', 'extensions'
as $function$
  with base as materialized (
    select a.id, a.asset_name, a.asset_unique_id, a.asset_type::text as atype, a.sewage_system_id as sys, a.rainfall_station_id as sid
    from sewage_assets a where a.organisation_id = p_org
  ),
  -- the river's spills of 15 minutes or more, read once, one row per overflow and day
  days as materialized (
    select e.asset_id, e.event_start::date as d, count(*)::int as n, max(e.event_end) as last_end
    from base b join spill_events e on e.asset_id = b.id
    where (e.duration_minutes is null or e.duration_minutes >= 15)
    group by 1, 2
  ),
  yr as materialized (
    select d.asset_id, d.d, d.n, b.sys, b.sid, b.atype,
      b.sys is not null and bool_or(b.atype in ('sewage_treatment_works', 'storm_tank')) over (partition by b.sys, d.d) as works_day
    from days d join base b on b.id = d.asset_id
    where p_year is null or (d.d >= make_date(p_year, 1, 1) and d.d < make_date(p_year + 1, 1, 1))
  ),
  ds as (
    select yr.asset_id,
      coalesce(sum(yr.n) filter (where not coalesce(rain.wet, false) and rain.ndays = 2), 0)::int as dry,
      coalesce(sum(yr.n) filter (where rain.wet), 0)::int as wet,
      sum(yr.n)::int as total
    from yr
    cross join lateral (
      select bool_or(coalesce(r.rainfall_mm, 0) > 0.25) as wet, count(distinct r.reading_date) as ndays
      from rainfall_readings r where r.station_id = yr.sid and r.reading_date between yr.d - 1 and yr.d) rain
    group by yr.asset_id
  ),
  pre as (
    select yr.asset_id, coalesce(sum(yr.n) filter (where not yr.works_day), 0)::int as pre_stw
    from yr
    where yr.atype in ('combined_sewer_overflow', 'pumping_station')
    group by yr.asset_id
  ),
  last_real as (select days.asset_id, max(days.last_end) as last_spill_end from days group by days.asset_id)
  select b.id, b.asset_name, b.asset_unique_id, b.atype, b.sys, sy.name,
         ls.status, ls.status_start, ls.latest_event_start, ls.latest_event_end, ls.captured_at,
         coalesce(ds.dry, 0), coalesce(ds.wet, 0), coalesce(ds.total, 0), coalesce(pre.pre_stw, 0),
         lr.last_spill_end,
         case when p_year is null then ea_counted_spills_total(b.id) else ea_counted_spills(b.id, p_year) end
  from base b
  left join sewage_systems sy on sy.id = b.sys
  left join lateral (
    select s.asset_id, s.status, s.status_start, s.latest_event_start, s.latest_event_end, s.captured_at
    from edm_snapshots s where s.asset_id = b.id order by s.captured_at desc limit 1) ls on true
  left join ds on ds.asset_id = b.id
  left join pre on pre.asset_id = b.id
  left join last_real lr on lr.asset_id = b.id
  where ls.asset_id is not null or ds.asset_id is not null
  order by b.asset_name;
$function$;
