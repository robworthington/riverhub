-- 0158: keep the "EA now covers it" clean-up under the API's 8-second statement limit.
--
-- prune_superseded_by_ea (0156) and prune_thames_superseded (0155) delete a company source's rows that
-- start on or before the EA's latest record. With no lower bound the planner read each overflow's
-- whole history (no index on `source`), and the first Wessex upload on 16 Dec 2026 timed out on it.
-- Company rows are only ever loaded after the cutoff of the day, and the EA's cutoff moves forward a
-- quarter at a time, so rows to remove are never more than 400 days before the new cutoff. With that
-- bound each overflow is one short range of the (asset_id, event_start) index: ~1.3 s for Wessex.

create or replace function public.prune_superseded_by_ea(p_prefix text, p_source text, p_cutoff timestamptz)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if p_source in ('ea-edm-startstop', 'sww-edm-feed') then
    raise exception 'prune_superseded_by_ea: % is not a company source', p_source;
  end if;
  delete from spill_events e
   using sewage_assets a
   where a.asset_unique_id like p_prefix || '%'
     and e.asset_id = a.id
     and e.event_start > p_cutoff - interval '400 days'
     and e.event_start <= p_cutoff
     and e.source = p_source;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.prune_thames_superseded(p_cutoff timestamptz)
returns integer language sql security definer set search_path = public as $$
  select public.prune_superseded_by_ea('TWL', 'thames-api', p_cutoff);
$$;
