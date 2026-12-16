-- 0156: helpers for loading a water company's own spill records after the EA's records end
-- (src/lib/southern.ts; the same job 0155 does for Thames, keyed by the company's id prefix).
--
-- official_cutoff(prefix): the latest EA start/stop spill on any of the company's outlets ('SWS' =
-- Southern Water), i.e. where the EA's official records currently end. The company sync loads only
-- spills that start after it.
-- prune_superseded_by_ea(prefix, source, cutoff): once a new EA release reaches further, the company
-- rows it now covers are removed, so a spill is never counted from both. Both are one index probe per
-- outlet.

create or replace function public.official_cutoff(p_prefix text)
returns timestamptz language sql stable security definer set search_path = public as $$
  select max(l.s)
    from sewage_assets a
    cross join lateral (select e.event_start s from spill_events e
                         where e.asset_id = a.id and e.source = 'ea-edm-startstop'
                         order by e.event_start desc limit 1) l
   where a.asset_unique_id like p_prefix || '%';
$$;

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
     and e.source = p_source
     and e.event_start <= p_cutoff;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.official_cutoff(text) from public, anon, authenticated;
revoke all on function public.prune_superseded_by_ea(text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.official_cutoff(text) to service_role;
grant execute on function public.prune_superseded_by_ea(text, text, timestamptz) to service_role;
