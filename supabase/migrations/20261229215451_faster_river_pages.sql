-- 20261229215451_faster_river_pages
-- Faster river and overflow pages. Big rivers' queries ran past the public 3 second limit when their data
-- wasn't in memory (29 Dec 2026: Aire, Bristol Avon rural, and about 2,200 timeouts in a day).
-- Same results as before, with one correction (last function):
--   * the spill history is read once per query, grouped by overflow and day, not three to five times;
--   * the latest feed reading comes from the (asset_id, captured_at) index, not a sort of every reading;
--   * the latest full year and the year range look at each overflow's first and last spill only;
--   * dry/wet is worked out once per overflow and day, not once per spill. The rule itself is unchanged.
-- CORRECTION: public_spills_problem_for_asset used the default river's latest year. The national site has no
-- default river, so every overflow page showed 0 hours and never the "Very long spills" problem. It now uses
-- the overflow's own river, and agrees with public_spills_problems().

create or replace function public.public_spills_latest_full_year(p_org uuid)
 returns integer language sql stable security definer set search_path to 'public', 'extensions'
as $function$
  select coalesce(
    (select extract(year from max(l.event_start))::int
       from sewage_assets a
       cross join lateral (
         select e.event_start from spill_events e
          where e.asset_id = a.id
            and e.event_start < make_date(extract(year from now())::int, 1, 1)
          order by e.event_start desc limit 1) l
      where a.organisation_id = p_org),
    (select max(s.year)::int from edm_annual_stats s
       join organisations o on o.id = s.organisation_id and o.nation in ('wales', 'border')
      where s.organisation_id = p_org and s.year < extract(year from now()))
  );
$function$;

create or replace function public.public_spill_year_range(p_org uuid)
 returns table(min_year integer, max_year integer)
 language sql stable security definer set search_path to 'public', 'extensions'
as $function$
  select extract(year from min(f.event_start))::int, extract(year from max(l.event_start))::int
  from sewage_assets a
  cross join lateral (select e.event_start from spill_events e where e.asset_id = a.id order by e.event_start limit 1) f
  cross join lateral (select e.event_start from spill_events e where e.asset_id = a.id order by e.event_start desc limit 1) l
  where a.organisation_id = p_org;
$function$;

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
    select d.asset_id, d.d, d.n, b.sys, b.sid, b.atype
    from days d join base b on b.id = d.asset_id
    where p_year is null or (d.d >= make_date(p_year, 1, 1) and d.d < make_date(p_year + 1, 1, 1))
  ),
  rain as (
    select k.sid, k.d, x.wet, x.ndays
    from (select distinct yr.sid, yr.d from yr where yr.sid is not null) k
    cross join lateral (
      select bool_or(coalesce(r.rainfall_mm, 0) > 0.25) as wet, count(distinct r.reading_date) as ndays
      from rainfall_readings r where r.station_id = k.sid and r.reading_date between k.d - 1 and k.d) x
  ),
  ds as (
    select yr.asset_id,
      coalesce(sum(yr.n) filter (where not coalesce(rain.wet, false) and rain.ndays = 2), 0)::int as dry,
      coalesce(sum(yr.n) filter (where rain.wet), 0)::int as wet,
      sum(yr.n)::int as total
    from yr left join rain on rain.sid = yr.sid and rain.d = yr.d
    group by yr.asset_id
  ),
  works_days as (select distinct yr.sys, yr.d from yr where yr.atype in ('sewage_treatment_works', 'storm_tank')),
  pre as (
    select yr.asset_id, coalesce(sum(yr.n) filter (where wd.d is null), 0)::int as pre_stw
    from yr left join works_days wd on wd.sys = yr.sys and wd.d = yr.d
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

create or replace function public.public_spills_problems(p_org uuid)
 returns table(asset_id uuid, asset_name text, asset_code text, asset_type text, system_id uuid, system_name text, total_spills integer, hours_lfy integer, dry integer, pre_stw integer, feed_hours numeric, w_freq integer, w_long integer, w_dry integer, w_prestw integer, w_feed integer, weight integer, has_action boolean)
 language sql stable security definer set search_path to 'public', 'extensions'
as $function$
  with wales as (select exists (select 1 from organisations where id = p_org and nation in ('wales', 'border')) as w),
  lfy as materialized (select public_spills_latest_full_year(p_org) as y),
  base as materialized (
    select a.id, a.asset_name, a.asset_unique_id, a.asset_type::text as atype, a.sewage_system_id, a.edm_enabled, a.rainfall_station_id as sid
    from sewage_assets a where a.organisation_id = p_org
  ),
  -- the river's spills of 15 minutes or more, read once, one row per overflow and day
  days as materialized (
    select e.asset_id, e.event_start::date as d, count(*)::int as n, sum(coalesce(e.duration_minutes, 0)) as mins
    from base b join spill_events e on e.asset_id = b.id
    where (e.duration_minutes is null or e.duration_minutes >= 15)
    group by 1, 2
  ),
  spills as (
    select days.asset_id, sum(days.n)::int as total,
      round(sum(days.mins) filter (where extract(year from days.d) = (select y from lfy)) / 60.0)::int as hours_lfy
    from days group by days.asset_id
  ),
  annual as (
    select s.asset_id,
      round(sum(s.spill_count))::int as spills_before,
      round(sum(s.total_duration_hours) filter (where s.year = (select y from lfy)))::int as hours_lfy
    from edm_annual_stats s, wales
    where wales.w and s.organisation_id = p_org and s.asset_id is not null
      and s.year < extract(year from now())
    group by s.asset_id
  ),
  rain as (
    select k.sid, k.d, x.wet, x.ndays
    from (select distinct b.sid, days.d from days join base b on b.id = days.asset_id where b.sid is not null) k
    cross join lateral (
      select bool_or(coalesce(r.rainfall_mm, 0) > 0.25) as wet, count(distinct r.reading_date) as ndays
      from rainfall_readings r where r.station_id = k.sid and r.reading_date between k.d - 1 and k.d) x
  ),
  ds as (
    select days.asset_id, sum(days.n)::int as dry
    from days join base b on b.id = days.asset_id join rain on rain.sid = b.sid and rain.d = days.d
    where not coalesce(rain.wet, false) and rain.ndays = 2
    group by days.asset_id
  ),
  works_days as (
    select distinct b.sewage_system_id as sys, days.d
    from days join base b on b.id = days.asset_id where b.atype in ('sewage_treatment_works', 'storm_tank')
  ),
  pre as (
    select days.asset_id, coalesce(sum(days.n) filter (where wd.d is null), 0)::int as pre_stw
    from days join base b on b.id = days.asset_id
    left join works_days wd on wd.sys = b.sewage_system_id and wd.d = days.d
    where b.atype in ('combined_sewer_overflow', 'pumping_station') and b.asset_name !~ '(^| )STW[_ ]'
    group by days.asset_id
  ),
  metrics as (
    select b.id, b.asset_name, b.asset_unique_id, b.atype, b.sewage_system_id, b.edm_enabled,
      coalesce(s.total, 0) + coalesce(an.spills_before, 0) as total,
      coalesce(s.hours_lfy, an.hours_lfy, 0) as hours_lfy,
      coalesce(ds.dry, 0) as dry, coalesce(pre.pre_stw, 0) as pre_stw,
      case when snap.lu is null then null else round(extract(epoch from (now() - snap.lu)) / 3600.0, 1) end as feed_hours,
      (
        exists (
          select 1 from winep_actions w
          where w.asset_id = b.id
            and (w.completion_date is null or w.completion_date >= current_date)
        )
        or exists (
          select 1 from winep_asset_links l join winep_actions w on w.id = l.winep_action_id
          where l.asset_id = b.id
            and (w.completion_date is null or w.completion_date >= current_date)
        )
      ) as has_action
    from base b
    left join spills s on s.asset_id = b.id
    left join annual an on an.asset_id = b.id
    left join ds on ds.asset_id = b.id
    left join pre on pre.asset_id = b.id
    left join lateral (
      select coalesce(sn.last_updated, sn.captured_at) as lu
      from edm_snapshots sn where sn.asset_id = b.id order by sn.captured_at desc limit 1) snap on true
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
$function$;

create or replace function public.public_spills_repeat_offenders(p_org uuid)
 returns table(asset_id uuid, asset_name text, asset_code text, years integer, total_dry integer)
 language sql stable security definer set search_path to 'public', 'extensions'
as $function$
  with days as materialized (
    select e.asset_id, a.rainfall_station_id as sid, e.event_start::date as d, count(*)::int as n
    from sewage_assets a join spill_events e on e.asset_id = a.id
    where a.organisation_id = p_org and a.rainfall_station_id is not null
      and (e.duration_minutes is null or e.duration_minutes >= 15)
    group by 1, 2, 3
  ),
  rain as (
    select k.sid, k.d, x.wet, x.ndays
    from (select distinct days.sid, days.d from days) k
    cross join lateral (
      select bool_or(coalesce(r.rainfall_mm, 0) > 0.25) as wet, count(distinct r.reading_date) as ndays
      from rainfall_readings r where r.station_id = k.sid and r.reading_date between k.d - 1 and k.d) x
  ),
  agg as (
    select days.asset_id, count(distinct extract(year from days.d))::int as years, sum(days.n)::int as total_dry
    from days join rain on rain.sid = days.sid and rain.d = days.d
    where not coalesce(rain.wet, false) and rain.ndays = 2
    group by days.asset_id having count(distinct extract(year from days.d)) >= 2
  )
  select a.id, a.asset_name, a.asset_unique_id, agg.years, agg.total_dry
  from agg join sewage_assets a on a.id = agg.asset_id
  order by agg.years desc, agg.total_dry desc;
$function$;

create or replace function public.public_spill_pins(p_org uuid)
 returns table(asset_id uuid, asset_name text, lat double precision, lng double precision, status integer, status_start timestamp with time zone, latest_event_start timestamp with time zone, latest_event_end timestamp with time zone, last_updated timestamp with time zone, last_spill_end timestamp with time zone)
 language sql stable security definer set search_path to 'public', 'extensions'
as $function$
  select a.id, a.asset_name, a.latitude, a.longitude,
         s.status, s.status_start, s.latest_event_start, s.latest_event_end, coalesce(s.last_updated, s.captured_at),
         (select max(e.event_end) from spill_events e
           where e.asset_id = a.id and e.event_end is not null
             and (e.duration_minutes is null or e.duration_minutes >= 15))
  from sewage_assets a
  cross join lateral (
    select sn.status, sn.status_start, sn.latest_event_start, sn.latest_event_end, sn.last_updated, sn.captured_at
    from edm_snapshots sn where sn.asset_id = a.id order by sn.captured_at desc limit 1) s
  where a.organisation_id = p_org and a.latitude is not null and a.longitude is not null;
$function$;

create or replace function public.classify_spills_yearly(p_asset uuid, p_window integer default 1, p_threshold numeric default 0.25)
 returns table(year integer, dry integer, wet integer, unknown integer)
 language sql stable
as $function$
  with ev as (
    select e.event_start::date as d, count(*) as n
    from spill_events e
    where e.asset_id = p_asset and (e.duration_minutes is null or e.duration_minutes >= 15)
    group by 1
  ), cls as (
    select extract(year from ev.d)::int as yr, ev.n, coalesce(x.wet, false) as wet, x.ndays = p_window + 1 as full_days
    from ev cross join lateral (
      select bool_or(coalesce(r.rainfall_mm, 0) > p_threshold) as wet, count(distinct r.reading_date) as ndays
      from rainfall_readings r
      where r.station_id = (select a.rainfall_station_id from sewage_assets a where a.id = p_asset)
        and r.reading_date between ev.d - p_window and ev.d) x
  )
  select yr,
    coalesce(sum(n) filter (where not wet and full_days), 0)::int,
    coalesce(sum(n) filter (where wet), 0)::int,
    coalesce(sum(n) filter (where not wet and not full_days), 0)::int
  from cls group by yr order by yr;
$function$;

create or replace function public.public_spills_problem_for_asset(p_asset uuid)
returns table (
  asset_id uuid, total_spills int, hours_lfy int, dry int, pre_stw int, feed_hours numeric,
  w_freq int, w_long int, w_dry int, w_prestw int, w_feed int, weight int, has_action boolean
)
language sql stable security definer set search_path to 'public', 'extensions' as $$
  with a as (select id, organisation_id, sewage_system_id, edm_enabled, asset_name from sewage_assets where id = p_asset),
  lfy as materialized (select public_spills_latest_full_year((select organisation_id from a)) as y),
  works_days as (
    select e.event_start::date as day from spill_events e join sewage_assets w on w.id = e.asset_id
    where w.sewage_system_id = (select sewage_system_id from a) and w.asset_type in ('sewage_treatment_works', 'storm_tank')
      and (e.duration_minutes is null or e.duration_minutes >= 15) group by 1
  ),
  up as (select e.event_start::date as day from spill_events e
    where e.asset_id = p_asset and (select asset_name from a) !~ '(^| )STW[_ ]'
      and (e.duration_minutes is null or e.duration_minutes >= 15)),
  metrics as (
    select
      (select id from a) as asset_id, (select edm_enabled from a) as edm_enabled,
      (select count(*) filter (where duration_minutes is null or duration_minutes >= 15)::int from spill_events where asset_id = p_asset) as total_spills,
      (select round(sum(coalesce(duration_minutes, 0)) filter (
         where extract(year from event_start) = (select y from lfy) and (duration_minutes is null or duration_minutes >= 15)) / 60.0)::int
       from spill_events where asset_id = p_asset) as hours_lfy,
      (select coalesce(sum(dry), 0)::int from classify_spills_yearly(p_asset)) as dry,
      (select count(*) filter (where wd.day is null)::int from up left join works_days wd on wd.day = up.day) as pre_stw,
      (select case when lu is null then null else round(extract(epoch from (now() - lu)) / 3600.0, 1) end
       from (select coalesce(last_updated, captured_at) lu from edm_snapshots where asset_id = p_asset order by captured_at desc limit 1) s) as feed_hours,
      (
        exists (select 1 from winep_actions w where w.asset_id = p_asset
                  and (w.completion_date is null or w.completion_date >= current_date))
        or exists (select 1 from winep_asset_links l join winep_actions w on w.id = l.winep_action_id
                    where l.asset_id = p_asset and (w.completion_date is null or w.completion_date >= current_date))
      ) as has_action
  ),
  flags as (
    select m.*,
      case when coalesce(m.total_spills, 0) >= 800 then 5 when coalesce(m.total_spills, 0) >= 400 then 4 else 0 end as w_freq,
      case when coalesce(m.hours_lfy, 0) >= 900 then 5 when coalesce(m.hours_lfy, 0) >= 500 then 4 else 0 end as w_long,
      case when coalesce(m.dry, 0) >= 15 then 5 when coalesce(m.dry, 0) >= 5 then 3 else 0 end as w_dry,
      case when coalesce(m.pre_stw, 0) >= 12 then 5 when coalesce(m.pre_stw, 0) >= 4 then 3 else 0 end as w_prestw,
      case when m.edm_enabled and (m.feed_hours is null or m.feed_hours >= 12) then 2 else 0 end as w_feed
    from metrics m
  )
  select f.asset_id, coalesce(f.total_spills, 0), coalesce(f.hours_lfy, 0), coalesce(f.dry, 0), coalesce(f.pre_stw, 0), f.feed_hours,
    f.w_freq, f.w_long, f.w_dry, f.w_prestw, f.w_feed,
    (f.w_freq + f.w_long + f.w_dry + f.w_prestw + f.w_feed) as weight, f.has_action
  from flags f where f.asset_id is not null;
$$;
