-- 0150: stop the hourly feed sync double-recording spills, and close spills it left open.
--
-- Two faults in spill_events, both from the hourly live-feed sync (src/lib/edm/sync.ts):
--
-- 1. Copies. The company feeds sometimes report the same spill start with a different fraction of a
--    second (e.g. 11:45:40.2 one hour, 11:45:40 the next). The sync upserts on (asset_id, event_start),
--    which matches exact times only, so each variant became its own row. On 11 Dec 2026 this was
--    2,393 extra rows on 1,578 overflows, nearly all in 2026. They inflate discharge-event, dry-spill
--    and before-the-works figures (found via Town Hill, Ermington SBB00911: 9 Dec and 30 Nov twice).
--
-- 2. Spills never closed. The sync only sees each outlet's latest event. If a spill ends and another
--    starts between two hourly polls, the first row stays ongoing = true with no end forever. On
--    11 Dec 2026 this was 10,555 rows on 2,004 overflows. They are real spills (the hourly snapshots
--    show them spilling), so they are closed rather than deleted.
--
-- Fix: delete the copies, round every stored time to the whole second, keep it that way with a
-- trigger (covers the sync and every importer), and add close_superseded_spills(), which the sync
-- now calls after each write and which this migration runs once over everything.

-- spill_events holds ~5.2M rows; the de-dup window scans them all.
set local statement_timeout = '15min';

-- ---------- 1. delete copies (same overflow, same start to the second) ----------
-- Keep the row with an end, then a closed one, then the earliest written.
with ranked as (
  select id, row_number() over (
           partition by asset_id, date_trunc('second', event_start)
           order by (event_end is null), ongoing, created_at, id) as rn
  from spill_events
)
delete from spill_events e using ranked r where e.id = r.id and r.rn > 1;

-- ---------- 2. round stored times to the whole second ----------
update spill_events
   set event_start = date_trunc('second', event_start),
       event_end   = date_trunc('second', event_end)
 where event_start <> date_trunc('second', event_start)
    or event_end   <> date_trunc('second', event_end);

-- ---------- 3. keep them rounded ----------
-- A BEFORE trigger runs before the ON CONFLICT check, so the sync's upsert now matches the existing row.
create or replace function public.spill_events_whole_seconds()
returns trigger language plpgsql set search_path = public as $$
begin
  new.event_start := date_trunc('second', new.event_start);
  new.event_end   := date_trunc('second', new.event_end);
  return new;
end $$;

drop trigger if exists spill_events_whole_seconds on public.spill_events;
create trigger spill_events_whole_seconds
  before insert or update of event_start, event_end on public.spill_events
  for each row execute function public.spill_events_whole_seconds();

-- ---------- 4. close spills a newer spill has replaced ----------
-- An open row is closed once the same overflow has a later spill. Its end is set to the last time the
-- hourly snapshots still showed it spilling (the feed's last_updated), so the duration is a minimum.
-- Where no snapshot shows that, the end stays unknown (null) and it still counts as one discharge event.
create or replace function public.close_superseded_spills(p_assets uuid[] default null)
returns integer language plpgsql set search_path = public as $$
declare n integer;
begin
  with open_rows as (
    select e.id, e.asset_id, e.event_start
    from spill_events e
    where e.ongoing and e.event_end is null
      and (p_assets is null or e.asset_id = any(p_assets))
      and exists (select 1 from spill_events b
                  where b.asset_id = e.asset_id and b.event_start > e.event_start)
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
