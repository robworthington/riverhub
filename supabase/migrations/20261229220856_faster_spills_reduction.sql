-- 20261229220856_faster_spills_reduction
-- The year-on-year reduction query took 3.0 s on Bristol Avon (rural), the public limit (follows #196).
-- It read the river's whole spill history twice, and counted spills for the current year, which it never shows.
-- Now: one index probe per overflow and year, and only years up to the latest full one. Same rows.

create or replace function public.public_spills_reduction(p_org uuid)
 returns table(asset_id uuid, asset_name text, asset_code text, system_name text, baseline_year integer, baseline integer, latest_year integer, latest integer, latest_events integer, pct_change integer, x_cap numeric, deadline text, verdict text, series jsonb)
 language sql stable security definer set search_path to 'public', 'extensions'
as $function$
  with lfy as materialized (select public_spills_latest_full_year(p_org) as y),
  wales as (select exists (select 1 from organisations where id = p_org and nation in ('wales', 'border')) as w),
  assets as materialized (select a.id from sewage_assets a where a.organisation_id = p_org),
  years as materialized (
    select generate_series((select r.min_year from public_spill_year_range(p_org) r), (select y from lfy)) as yr
  ),
  -- years with a spill on record, up to the latest full year: one index probe per overflow and year
  ay as (
    select a.id as asset_id, y.yr
    from assets a cross join years y
    cross join lateral (
      select 1 from spill_events e
      where e.asset_id = a.id and e.event_start >= make_date(y.yr, 1, 1) and e.event_start < make_date(y.yr + 1, 1, 1)
      order by e.event_start limit 1) hit
    union
    -- Wales: the annual returns are the record before River Hub's own readings began
    select s.asset_id, s.year::int
    from edm_annual_stats s, wales
    where wales.w and s.organisation_id = p_org and s.asset_id is not null and s.year <= (select y from lfy)
  ),
  py as materialized (select ay.asset_id, ay.yr, ea_counted_spills(ay.asset_id, ay.yr) as n from ay),
  agg as (
    select py.asset_id,
      jsonb_agg(jsonb_build_object('year', yr, 'count', n) order by yr) as series,
      min(yr) as first_yr,
      (array_agg(n order by yr))[1] as first_n,
      bool_or(yr = 2020) as has_2020,
      max(n) filter (where yr = 2020) as n_2020,
      max(n) filter (where yr = (select y from lfy)) as n_latest
    from py group by py.asset_id
  ),
  base_latest as (
    select a.asset_id, a.series,
      case when a.has_2020 then 2020 else a.first_yr end as baseline_year,
      coalesce(a.n_2020, a.first_n) as baseline,
      (select y from lfy) as latest_year,
      coalesce(a.n_latest, 0) as latest,
      (select count(*)::int from spill_events e
        where e.asset_id = a.asset_id
          and e.event_start >= make_date((select y from lfy), 1, 1) and e.event_start < make_date((select y from lfy) + 1, 1, 1)
          and (e.duration_minutes is null or e.duration_minutes >= 15)) as latest_events
    from agg a
  )
  select bl.asset_id, sa.asset_name, sa.asset_unique_id, sy.name,
    bl.baseline_year, bl.baseline, bl.latest_year, bl.latest, bl.latest_events,
    case when bl.baseline > 0 then round((bl.latest - bl.baseline)::numeric / bl.baseline * 100)::int end as pct_change,
    round(bl.latest / 10.0, 1) as x_cap,
    coalesce(sa.sodrp_deadline, '2050') as deadline,
    case when bl.latest <= 10 then 'within'
         when bl.baseline is not null and bl.latest > bl.baseline then 'rising' else 'falling' end as verdict,
    bl.series
  from base_latest bl
  join sewage_assets sa on sa.id = bl.asset_id
  left join sewage_systems sy on sy.id = sa.sewage_system_id
  where bl.baseline is not null or bl.latest > 0
  order by bl.latest desc, x_cap desc;
$function$;
