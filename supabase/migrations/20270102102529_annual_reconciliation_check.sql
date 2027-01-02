-- Reconcile the EA annual return against the granular start/stop feed, per asset.
--
-- For the latest annual-return year, each asset's official annual spill hours should be close to the
-- sum of the hours from the granular spill_events for that asset. They match almost exactly where the
-- granular feed has the asset (the Dart's 2025 assets sit at 98-100%); the failure mode is an asset
-- with a material annual return but little or no granular data (the granular feed is missing it, or the
-- asset_id/outlet match failed on import), or the reverse, granular far above the annual (double count).
--
-- Weekly warn: persistent feed-coverage gaps would otherwise email every week. Shows the diverging
-- asset-years so they can be chased; promote to 'fail' if proactive alerting is wanted.
--
-- Params let it be re-run for a specific year or tolerance:
--   select * from run_annual_reconciliation();            -- latest year, defaults
--   select * from run_annual_reconciliation(2024);        -- a specific year
create or replace function public.run_annual_reconciliation(
  p_year      int     default null,   -- default: the most recent annual-return year
  p_min_hours numeric default 24,     -- only assets with at least this many annual hours ("material")
  p_floor     numeric default 0.5,    -- flag if granular < annual * floor (under-report / missing)
  p_ceil      numeric default 1.3     -- flag if granular > annual * ceil  (over-report / double count)
)
returns table (name text, severity text, ok boolean, detail text)
language plpgsql security definer set search_path = public as $$
declare
  v_year   int := coalesce(p_year, (select max(year) from edm_annual_stats));
  v_n      int;
  v_detail text;
begin
  with gran as (
    select asset_id, sum(duration_minutes) / 60.0 as hrs
    from spill_events
    where asset_id is not null
      and (extract(year from event_start))::int = v_year
    group by asset_id
  ),
  mism as (
    select o.river_slug,
           coalesce(a.site_name, a.outlet_id, 'unknown') as site,
           a.total_duration_hours as ann,
           coalesce(g.hrs, 0)      as gran
    from edm_annual_stats a
    join organisations o on o.id = a.organisation_id
    left join gran g on g.asset_id = a.asset_id
    where a.year = v_year
      and a.total_duration_hours >= p_min_hours
      and ( coalesce(g.hrs, 0) < a.total_duration_hours * p_floor
         or coalesce(g.hrs, 0) > a.total_duration_hours * p_ceil )
  )
  select (select count(*) from mism),
         (select string_agg(
                   format('%s %s: annual %sh vs granular %sh (%s%%)',
                          river_slug, site, round(ann)::int, round(gran)::int,
                          round(100 * gran / nullif(ann, 0))::int),
                   '; ' order by abs(ann - gran) desc)
            from (select * from mism order by abs(ann - gran) desc limit 20) t)
    into v_n, v_detail;

  return query select
    format('reconciliation: granular hours match the annual return (%s)', v_year)::text,
    'warn'::text,
    coalesce(v_n, 0) = 0,
    case when coalesce(v_n, 0) = 0
         then format('all material assets (>=%sh) within tolerance for %s', round(p_min_hours)::int, v_year)
         else format('%s asset-year(s) in %s differ from the annual return by more than the tolerance '
                     || '(granular <%s%% or >%s%% of annual; material = >=%sh). Worst: %s',
                     v_n, v_year, round(p_floor * 100)::int, round(p_ceil * 100)::int,
                     round(p_min_hours)::int, v_detail) end;
end $$;

revoke execute on function public.run_annual_reconciliation(int, numeric, numeric, numeric) from public, anon;
grant execute on function public.run_annual_reconciliation(int, numeric, numeric, numeric) to service_role;

notify pgrst, 'reload schema';
