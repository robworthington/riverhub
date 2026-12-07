-- national live rollup: base "reporting" on our fetch time, not the feed's self-reported last_updated.
--
-- Some water-company feeds (Northumbrian, Southern) set LastUpdated to each outlet's last STATUS CHANGE,
-- not the last poll — so a dry overflow that hasn't changed state in weeks carries a stale last_updated
-- even though we poll it hourly. The old `reporting = last_updated > now()-2h` therefore read ~0 for those
-- companies (Southern showed 6 of ~989; a newly-loaded Northumbrian river showed 0 of 398), wrongly
-- implying their monitoring was dark. "Is this monitor reporting to us" is really "did our hourly poll get
-- a fresh record for it" = captured_at within 2h — the same freshness the public "feeds not reporting"
-- tile already uses. Feeds that do refresh last_updated each poll (Yorkshire, Welsh, Severn Trent, Thames)
-- are unchanged, because their captured_at is fresh too. spilling/stopped keep using last_updated: they key
-- on recent status CHANGES, which every feed's last_updated does capture.
create or replace function public.refresh_national_live()
 returns integer
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
 set statement_timeout to '60s'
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
           coalesce(l.captured_at > now() - interval '2 hours', false) as reporting,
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
