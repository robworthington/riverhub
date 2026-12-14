-- 0155: helpers for loading Thames Water spills from its open data API (src/lib/thames.ts).
--
-- thames_official_cutoff(): the latest EA start/stop spill on any Thames outlet, i.e. where the EA's
-- official records currently end. The Thames sync loads only spills that start after it.
-- prune_thames_superseded(cutoff): once a new EA release reaches further, the thames-api rows it now
-- covers are removed, so a spill is never counted from both. Both are one index probe per Thames outlet.

create or replace function public.thames_official_cutoff()
returns timestamptz language sql stable security definer set search_path = public as $$
  select max(l.s)
    from sewage_assets a
    cross join lateral (select e.event_start s from spill_events e
                         where e.asset_id = a.id and e.source = 'ea-edm-startstop'
                         order by e.event_start desc limit 1) l
   where a.asset_unique_id like 'TWL%';
$$;

create or replace function public.prune_thames_superseded(p_cutoff timestamptz)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  delete from spill_events e
   using sewage_assets a
   where a.asset_unique_id like 'TWL%'
     and e.asset_id = a.id
     and e.source = 'thames-api'
     and e.event_start <= p_cutoff;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.thames_official_cutoff() from public, anon, authenticated;
revoke all on function public.prune_thames_superseded(timestamptz) from public, anon, authenticated;
grant execute on function public.thames_official_cutoff() to service_role;
grant execute on function public.prune_thames_superseded(timestamptz) to service_role;
