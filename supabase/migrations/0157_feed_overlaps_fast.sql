-- 0157: make the live-feed double-count clean-up fast enough for the API's 8-second statement limit.
--
-- prune_feed_overlaps() (0154) and the weekly check B5 found live-feed rows by `source`, which has no
-- index, and the planner hash-joined them against all 5M official rows: 39–56 s by 16 Dec 2026, so the
-- nightly edm-sync call and the weekly check both timed out.
--
-- 1. A partial index on the ~55k live-feed rows only.
-- 2. prune_feed_overlaps(p_prefix): one company (overflow id prefix, e.g. 'DCW') at a time, each
--    live-feed row checked with one index probe for an overlapping official spill. edm-sync loops over
--    feed_prefixes() at 03:00. The no-argument version stays for manual use (it can exceed 8 s).
-- 3. B5 in run_weekly_data_checks() uses the same per-row probe.
-- Overlap rule unchanged from 0154: same overflow, official start within 60 days before, open ends
-- count as 15 minutes, ongoing feed rows kept.

create index if not exists spill_events_feed_idx
  on public.spill_events (asset_id, event_start)
  where source = 'sww-edm-feed';

create or replace function public.feed_prefixes()
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct left(a.asset_unique_id, 3) order by left(a.asset_unique_id, 3)), '{}')
    from spill_events f join sewage_assets a on a.id = f.asset_id
   where f.source = 'sww-edm-feed';
$$;

create or replace function public.prune_feed_overlaps(p_prefix text)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  delete from spill_events d
   where d.id in (
     select f.id
       from sewage_assets a
       join spill_events f on f.asset_id = a.id and f.source = 'sww-edm-feed' and not f.ongoing
       cross join lateral (
         select 1 from spill_events o
          where o.asset_id = f.asset_id
            and o.event_start > f.event_start - interval '60 days'
            and o.event_start < coalesce(f.event_end, f.event_start + interval '15 minutes')
            and o.source <> 'sww-edm-feed'
            and coalesce(o.event_end, o.event_start + interval '15 minutes') > f.event_start
          limit 1) x
      where a.asset_unique_id like p_prefix || '%');
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.feed_prefixes() from public, anon, authenticated;
revoke all on function public.prune_feed_overlaps(text) from public, anon, authenticated;
grant execute on function public.feed_prefixes() to service_role;
grant execute on function public.prune_feed_overlaps(text) to service_role;

-- B5 with the per-row probe; the rest of the function is as in 0154.
create or replace function public.run_weekly_data_checks()
returns table (name text, severity text, ok boolean, detail text)
language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
  v_detail text;
begin
  -- B5: no live-feed spill overlaps an official one (edm-sync prunes them nightly).
  select count(*) into v_n
    from spill_events f
    cross join lateral (
      select 1 from spill_events o
       where o.asset_id = f.asset_id
         and o.event_start > f.event_start - interval '60 days'
         and o.event_start < coalesce(f.event_end, f.event_start + interval '15 minutes')
         and o.source <> 'sww-edm-feed'
         and coalesce(o.event_end, o.event_start + interval '15 minutes') > f.event_start
       limit 1) x
   where f.source = 'sww-edm-feed' and not f.ongoing;
  return query select 'spills: no live-feed spill double counts an official one'::text, 'fail'::text, v_n = 0,
    case when v_n = 0 then 'none' else format('%s live-feed spill(s) overlap official records', v_n) end;

  -- B6: how recent each company's official start/stop records are. After that date a river's figures
  -- come from the hourly live feed alone, which misses short spills between polls.
  select string_agg(format('%s %s', co, to_char(latest, 'DD Mon YYYY')), '; ' order by latest), count(*) filter (where latest < now() - interval '120 days')
    into v_detail, v_n
    from (select o.company_name co, max(l.latest) latest
            from organisations o
            join sewage_assets a on a.organisation_id = o.id
            cross join lateral (select e.event_start latest from spill_events e
                                 where e.asset_id = a.id and e.source <> 'sww-edm-feed'
                                 order by e.event_start desc limit 1) l
           where o.live
           group by o.company_name) c;
  return query select 'spills: official records more than 120 days old (live feed only since)'::text, 'warn'::text, true,
    format('%s compan%s behind. Latest official spill by company: %s', v_n, case when v_n = 1 then 'y' else 'ies' end, v_detail);

  -- C: annual figures. A company-year with under half the outlets of that company's typical year has
  -- probably failed to match on import.
  select count(*), string_agg(format('%s %s: %s outlets (typical %s)', co, year, n, typ), '; ')
    into v_n, v_detail
    from (select y.co, y.year, y.n, m.typ
            from (select o.company_name co, s.year, count(*) n
                    from edm_annual_stats s join organisations o on o.id = s.organisation_id
                   where s.year >= 2021
                   group by o.company_name, s.year) y
            join (select co, percentile_disc(0.5) within group (order by n) typ
                    from (select o.company_name co, s.year, count(*) n
                            from edm_annual_stats s join organisations o on o.id = s.organisation_id
                           where s.year >= 2021
                           group by o.company_name, s.year) z
                   group by co) m on m.co = y.co) x
   where n < typ / 2;
  return query select 'annual figures: no company-year missing most of its outlets'::text, 'fail'::text, v_n = 0,
    case when v_n = 0 then 'all company-years complete' else format('%s: %s', v_n, v_detail) end;
end $$;
