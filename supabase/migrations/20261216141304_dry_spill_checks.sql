-- 20261216141304_dry_spill_checks
-- Dry-spill checks (data checks plan, section E), run daily by /api/cron/data-check.
--
-- classify_spills() labels a spill dry only when the overflow's rain gauge has a reading for the spill
-- day and the day before, all at or under 0.25 mm; any reading over that makes it wet; anything else is
-- 'unknown'. So the risks are missing or distant gauges and gaps in the rain record, which leave spills
-- 'unknown' and understate dry spills. (The plan's E2, "labels reproducible against stored labels",
-- doesn't apply: labels aren't stored, they're worked out on each request. E4, board vs problems list,
-- already runs per river in the daily page checks.)
--
-- E3  rain gauges reporting: rivers whose newest rain reading is more than 10 days old. EA "qualified"
--     daily totals arrive about a week late, so 10 days catches a stalled feed without flagging that.
-- E1  spills that can't be classified: share 'unknown' among spills 8-37 days ago (giving late rain data
--     a week to arrive), with the rivers over 20%.
-- E1b overflows that spilled in the last 90 days with no rain gauge assigned.
-- E1c overflows more than 25 km from their assigned gauge.
-- All are warnings: they mark where dry-spill counts are understated, not wrong figures.

create or replace function public.run_dry_spill_checks()
returns table (name text, severity text, ok boolean, detail text)
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_n integer;
  v_m integer;
  v_detail text;
begin
  -- E3
  select count(*), string_agg(format('%s (%s)', slug, coalesce(to_char(latest, 'DD Mon'), 'none')), ', ' order by latest nulls first)
    into v_n, v_detail
    from (select o.river_slug slug, max(l.d) latest
            from organisations o
            left join rainfall_stations s on s.organisation_id = o.id and s.ea_enabled
            left join lateral (select r.reading_date d from rainfall_readings r
                                where r.station_id = s.id order by r.reading_date desc limit 1) l on true
           where o.live
           group by o.river_slug) x
   where latest is null or latest < current_date - 10;
  return query select 'dry spills: every live river has rain data from the last 10 days'::text, 'warn'::text, v_n = 0,
    case when v_n = 0 then 'all live rivers have recent rain readings'
         else format('%s river(s) with no rain reading since: %s', v_n, left(v_detail, 600)) end;

  -- E1
  with ev as (
    select a.organisation_id org, a.rainfall_station_id sid, e.event_start::date d
      from organisations o
      join sewage_assets a on a.organisation_id = o.id
      join spill_events e on e.asset_id = a.id
                         and e.event_start >= current_date - 37 and e.event_start < current_date - 7
     where o.live),
  k as (select distinct sid, d from ev where sid is not null),
  cov as (select k.sid, k.d, x.wet, x.nd
            from k cross join lateral (
              select bool_or(coalesce(r.rainfall_mm, 0) > 0.25) wet, count(distinct r.reading_date) nd
                from rainfall_readings r where r.station_id = k.sid and r.reading_date between k.d - 1 and k.d) x),
  per as (select o.river_slug slug, count(*) n,
                 count(*) filter (where ev.sid is null or (not coalesce(cov.wet, false) and coalesce(cov.nd, 0) < 2)) unk
            from ev join organisations o on o.id = ev.org
            left join cov on cov.sid = ev.sid and cov.d = ev.d
           group by 1)
  select coalesce(sum(unk), 0)::int, coalesce(sum(n), 0)::int,
         string_agg(format('%s %s%%', slug, round(100.0 * unk / n)), ', ' order by unk::numeric / n desc)
           filter (where n >= 20 and unk > 0.2 * n)
    into v_n, v_m, v_detail
    from per;
  return query select 'dry spills: recent spills that can''t be classified dry or wet'::text, 'warn'::text,
    v_detail is null,
    format('%s of %s spills 8-37 days ago are unknown (%s%%)%s', v_n, v_m,
           case when v_m > 0 then round(100.0 * v_n / v_m, 1) else 0 end,
           case when v_detail is null then '' else '. Rivers over 20%: ' || left(v_detail, 600) end);

  -- E1b
  select count(*), count(distinct a.organisation_id) into v_n, v_m
    from sewage_assets a join organisations o on o.id = a.organisation_id and o.live
   where a.rainfall_station_id is null
     and exists (select 1 from spill_events e where e.asset_id = a.id and e.event_start >= current_date - 90);
  return query select 'dry spills: every overflow that spills has a rain gauge'::text, 'warn'::text, v_n = 0,
    case when v_n = 0 then 'all spilling overflows have a gauge'
         else format('%s overflow(s) on %s river(s) spilled in the last 90 days with no gauge (always unknown)', v_n, v_m) end;

  -- E1c
  select count(*) into v_n
    from sewage_assets a
    join organisations o on o.id = a.organisation_id and o.live
    join rainfall_stations s on s.id = a.rainfall_station_id
   where a.latitude is not null and s.latitude is not null
     and ST_DWithin(ST_SetSRID(ST_MakePoint(a.longitude, a.latitude), 4326)::geography,
                    ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326)::geography, 25000) is false;
  return query select 'dry spills: overflows within 25 km of their rain gauge'::text, 'warn'::text, v_n = 0,
    case when v_n = 0 then 'all gauges within 25 km'
         else format('%s overflow(s) more than 25 km from their gauge (median is about 5 km)', v_n) end;
end $$;

revoke all on function public.run_dry_spill_checks() from public, anon, authenticated;
grant execute on function public.run_dry_spill_checks() to service_role;
