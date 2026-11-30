-- 0145: let the edm-sync cron's rollup refreshes run through the API again.
--
-- Supabase's API connections load the safeupdate guard, which rejects a DELETE with no WHERE clause
-- ("DELETE requires a WHERE clause", HTTP 400). Two refresh functions empty a table that way:
--   * refresh_national_live() (rewritten in 0144) does `delete from national_asset_live;`. Every hourly
--     call has failed since 0144 went in (20:16 UTC, 29 Nov 2026), so the home page's live figures froze
--     at 20:00 on 29 Nov and it told visitors the feeds had stopped updating. The feeds were fine.
--   * refresh_river_neighbours(), called at the end of refresh_national_record(), does
--     `delete from river_neighbours;`, so the cron's record refresh has failed for longer still (record
--     figures have been refreshed by hand after each load).
-- The functions worked when run directly in SQL, where safeupdate isn't loaded. Same bodies, with
-- `where true` added to those two deletes.

create or replace function public.refresh_national_live()
returns integer language plpgsql security definer
set search_path to 'public', 'extensions' set statement_timeout to '60s'
as $function$
declare n integer;
begin
  drop table if exists _nl;
  create temp table _nl on commit drop as
    select o.id as org_id, a.asset_unique_id as asset_uid,
           l.captured_at is not null as monitored,
           coalesce(l.status = 1 and l.last_updated > now() - interval '24 hours', false) as spilling,
           coalesce(coalesce(l.status, 0) <> 1
                    and l.latest_event_end > now() - interval '48 hours'
                    and l.last_updated > now() - interval '24 hours', false) as stopped,
           coalesce(l.last_updated > now() - interval '2 hours', false) as reporting,
           l.last_updated
    from organisations o
    left join sewage_assets a on a.organisation_id = o.id
    left join lateral (
      select s.captured_at, s.status, s.last_updated, s.latest_event_end
      from edm_snapshots s where s.asset_id = a.id
      order by s.captured_at desc limit 1
    ) l on true
    where o.river_slug is not null;

  insert into national_river_rollup as t
    (org_id, monitors, spilling_now, stopped_48h, reporting, live_as_of, live_refreshed_at, refreshed_at)
  select org_id,
         count(*) filter (where monitored)::int,
         count(*) filter (where spilling)::int,
         count(*) filter (where stopped)::int,
         count(*) filter (where reporting)::int,
         max(last_updated),
         now(), now()
  from _nl
  group by org_id
  on conflict (org_id) do update set
    monitors          = excluded.monitors,
    spilling_now      = excluded.spilling_now,
    stopped_48h       = excluded.stopped_48h,
    reporting         = excluded.reporting,
    live_as_of        = excluded.live_as_of,
    live_refreshed_at = excluded.live_refreshed_at,
    refreshed_at      = excluded.refreshed_at;
  get diagnostics n = row_count;

  delete from national_asset_live where true;   -- safeupdate: an API call rejects a DELETE with no WHERE
  insert into national_asset_live (org_id, asset_uid, monitored, spilling, stopped, reporting)
  select org_id, asset_uid, bool_or(monitored), bool_or(spilling), bool_or(stopped), bool_or(reporting)
  from _nl where asset_uid is not null
  group by org_id, asset_uid;

  drop table if exists _nl;
  return n;
end $function$;

create or replace function public.refresh_river_neighbours()
returns void language plpgsql security definer
set search_path to 'public', 'extensions' set statement_timeout to '60s'
as $function$
begin
  delete from river_neighbours where true;   -- safeupdate: an API call rejects a DELETE with no WHERE

  with pts as (
    select o.id as org_id,
           ST_Collect(ST_SetSRID(ST_MakePoint(a.longitude, a.latitude), 4326))::geography as g
    from organisations o
    join sewage_assets a on a.organisation_id = o.id
    where o.river_slug is not null and a.latitude is not null and a.longitude is not null
    group by o.id
  ),
  pairs as (
    select p1.org_id, p2.org_id as neighbour_id, ST_Distance(p1.g, p2.g)::int as distance_m
    from pts p1
    join pts p2 on p2.org_id <> p1.org_id and ST_DWithin(p1.g, p2.g, 60000)
  ),
  ranked as (
    select *, row_number() over (partition by org_id order by distance_m, neighbour_id) as rank
    from pairs
  )
  insert into river_neighbours (org_id, neighbour_id, distance_m, rank)
  select org_id, neighbour_id, distance_m, rank from ranked where rank <= 5;
end;
$function$;
