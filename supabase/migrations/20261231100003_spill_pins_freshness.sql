-- The map judged a feed's freshness by the company's own timestamp. South West Water, Southern and
-- Northumbrian only change theirs when a spill starts or stops, so about 3,300 working monitors showed
-- as "no data" on 31 Dec 2026, 94 of them spilling. Use our own reading time, as the board has since
-- 0062 and 0077.
create or replace function public.public_spill_pins(p_org uuid)
 returns table(asset_id uuid, asset_name text, lat double precision, lng double precision, status integer, status_start timestamp with time zone, latest_event_start timestamp with time zone, latest_event_end timestamp with time zone, last_updated timestamp with time zone, last_spill_end timestamp with time zone)
 language sql stable security definer set search_path to 'public', 'extensions'
as $function$
  select a.id, a.asset_name, a.latitude, a.longitude,
         s.status, s.status_start, s.latest_event_start, s.latest_event_end, s.captured_at,
         (select max(e.event_end) from spill_events e
           where e.asset_id = a.id and e.event_end is not null
             and (e.duration_minutes is null or e.duration_minutes >= 15))
  from sewage_assets a
  cross join lateral (
    select sn.status, sn.status_start, sn.latest_event_start, sn.latest_event_end, sn.captured_at
    from edm_snapshots sn where sn.asset_id = a.id order by sn.captured_at desc limit 1) s
  where a.organisation_id = p_org and a.latitude is not null and a.longitude is not null;
$function$;
