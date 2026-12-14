-- 0154: stop live-feed spills double counting official ones + weekly data checks (data checks plan, Phase 2).
--
-- 1. Double counting. A spill can reach spill_events twice: once from the hourly live feed
--    (source 'sww-edm-feed') and again, with a slightly different start time, when the official
--    start/stop records for that period are imported (EA, Welsh Water, SWW history). On 14 Dec 2026
--    648 live-feed rows overlapped an official spill on the same overflow. Official records win:
--      a. spill_events_guard (0153) now skips inserting a live-feed spill that overlaps an official one;
--      b. prune_feed_overlaps() deletes live-feed rows an official import has since covered. It runs once
--         here and daily from edm-sync (prune hour).
-- 2. run_weekly_data_checks() (service role): double counting, how recent each company's official
--    records are, and whether any company-year of annual figures is missing most of its outlets
--    (United Utilities 2023 had 14 of ~2,150, fixed by the import_edm.py crosswalk).

-- ---------- 1a. guard ----------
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
  -- a live-feed spill already in the official record for this overflow is not a second spill
  if tg_op = 'INSERT' and new.source = 'sww-edm-feed' and exists (
       select 1 from spill_events o
        where o.asset_id = new.asset_id
          and o.source <> 'sww-edm-feed'
          and o.event_start > new.event_start - interval '60 days'
          and o.event_start < coalesce(new.event_end, new.event_start + interval '15 minutes')
          and coalesce(o.event_end, o.event_start + interval '15 minutes') > new.event_start) then
    return null;
  end if;
  return new;
end $$;

-- ---------- 1b. prune ----------
create or replace function public.prune_feed_overlaps()
returns integer language plpgsql set search_path = public as $$
declare n integer;
begin
  delete from spill_events f
   where f.source = 'sww-edm-feed'
     and not f.ongoing
     and exists (
       select 1 from spill_events o
        where o.asset_id = f.asset_id
          and o.source <> 'sww-edm-feed'
          and o.event_start > f.event_start - interval '60 days'
          and o.event_start < coalesce(f.event_end, f.event_start + interval '15 minutes')
          and coalesce(o.event_end, o.event_start + interval '15 minutes') > f.event_start);
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.prune_feed_overlaps() from public, anon, authenticated;
grant execute on function public.prune_feed_overlaps() to service_role;

select public.prune_feed_overlaps();

-- ---------- 2. weekly checks ----------
create or replace function public.run_weekly_data_checks()
returns table (name text, severity text, ok boolean, detail text)
language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
  v_detail text;
begin
  -- B5: no live-feed spill overlaps an official one (prune_feed_overlaps runs daily).
  select count(*) into v_n from spill_events f
   where f.source = 'sww-edm-feed' and not f.ongoing
     and exists (select 1 from spill_events o
                  where o.asset_id = f.asset_id and o.source <> 'sww-edm-feed'
                    and o.event_start > f.event_start - interval '60 days'
                    and o.event_start < coalesce(f.event_end, f.event_start + interval '15 minutes')
                    and coalesce(o.event_end, o.event_start + interval '15 minutes') > f.event_start);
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

revoke all on function public.run_weekly_data_checks() from public, anon, authenticated;
grant execute on function public.run_weekly_data_checks() to service_role;
