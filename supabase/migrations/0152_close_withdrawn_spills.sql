-- Close live-feed spills that the company's feed has since withdrawn.
--
-- close_superseded_spills() (0150) closes an open row only once a LATER spill exists on the same
-- overflow. Sometimes the feed reports a spill start, then drops it: its latest event goes back to an
-- older one (or to none). No later spill ever arrives, so the row stayed "ongoing" for days
-- (e.g. SWS00537 open since 11 Dec while the feed's latest event was 18-19 Nov).
--
-- The function now also closes an open live-feed row when the overflow's newest snapshot
--   * was captured in the last 3 hours (so a feed outage never closes anything),
--   * was captured after the row started, and
--   * gives a latest event start that is earlier than the row's start, or none at all.
-- The end is set the same way as for superseded rows: the last time a snapshot still showed this
-- spill, else unknown (null). Rows loaded from EA / company history files are never touched here.

create or replace function public.close_superseded_spills(p_assets uuid[] default null)
returns integer language plpgsql set search_path = public as $$
declare n integer;
begin
  with open_rows as (
    select e.id, e.asset_id, e.event_start
    from spill_events e
    where e.ongoing and e.event_end is null
      and (p_assets is null or e.asset_id = any(p_assets))
      and (
        -- superseded: the same overflow has a later spill
        exists (select 1 from spill_events b
                where b.asset_id = e.asset_id and b.event_start > e.event_start)
        -- withdrawn: the feed's newest snapshot no longer reports this spill or anything after it
        or (e.source = 'sww-edm-feed' and exists (
              select 1 from (
                select s.captured_at, s.latest_event_start
                from edm_snapshots s
                where s.asset_id = e.asset_id
                order by s.captured_at desc
                limit 1) latest
              where latest.captured_at > now() - interval '3 hours'
                and latest.captured_at > e.event_start
                and (latest.latest_event_start is null
                     or date_trunc('second', latest.latest_event_start) < e.event_start)))
      )
  ), seen as (
    select o.id, o.event_start,
      (select max(coalesce(s.last_updated, s.captured_at))
         from edm_snapshots s
        where s.asset_id = o.asset_id and s.captured_at >= o.event_start and s.status = 1
          and date_trunc('second', s.latest_event_start) = o.event_start) as last_seen
    from open_rows o
  )
  update spill_events e
     set ongoing = false,
         event_end = case when s.last_seen > s.event_start then s.last_seen end,
         updated_at = now()
    from seen s
   where e.id = s.id;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.close_superseded_spills(uuid[]) from public, anon, authenticated;
grant execute on function public.close_superseded_spills(uuid[]) to service_role;

select public.close_superseded_spills();
