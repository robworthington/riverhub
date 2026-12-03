-- 0146: make public_spills_problems(p_org) fast enough for the biggest rivers.
--
-- /r/<slug>/explore/spills/gaps (and the /why pages) call public_spills_problems. On the largest
-- catchments (aire 430 overflows, calder-yorkshire, don, trent) it took ~5.5 s, over the anon role's
-- 3 s statement_timeout. publicRpc retried three times and then threw, so the page returned HTTP 500
-- after ~10.6 s.
--
-- EXPLAIN ANALYZE for aire showed 4.6 s of the 5.5 s was the has_action check:
--   exists (select 1 from winep_actions w
--           where (w.asset_id = b.id or exists (... winep_asset_links l ... l.asset_id = b.id)) ...)
-- The OR stops Postgres using winep_actions_asset_id_idx, so it seq-scanned the whole national
-- winep_actions table (~16k rows) once per overflow (430 loops, ~716k buffer hits).
--
-- Fix: split the OR into two EXISTS, one per path, each served by an index
-- (winep_actions_asset_id_idx; winep_asset_links_asset_idx + winep_actions_pkey). Same result.
-- That part drops from ~4,600 ms to ~55 ms for aire. Rest of the body is unchanged from the live
-- definition (0142).

create or replace function public.public_spills_problems(p_org uuid)
 returns table(asset_id uuid, asset_name text, asset_code text, asset_type text, system_id uuid, system_name text, total_spills integer, hours_lfy integer, dry integer, pre_stw integer, feed_hours numeric, w_freq integer, w_long integer, w_dry integer, w_prestw integer, w_feed integer, weight integer, has_action boolean)
 language sql
 stable security definer
 set search_path to 'public', 'extensions'
as $function$
  with org as (select p_org as id),
  wales as (select exists (select 1 from organisations where id = p_org and nation in ('wales', 'border')) as w),
  lfy as (select public_spills_latest_full_year(p_org) as y),
  base as (
    select a.id, a.asset_name, a.asset_unique_id, a.asset_type::text as atype, a.sewage_system_id, a.edm_enabled
    from sewage_assets a where a.organisation_id = (select id from org)
  ),
  spills as (
    select e.asset_id,
      count(*) filter (where e.duration_minutes is null or e.duration_minutes >= 15)::int as total,
      round(sum(coalesce(e.duration_minutes, 0)) filter (
        where extract(year from e.event_start) = (select y from lfy) and (e.duration_minutes is null or e.duration_minutes >= 15)
      ) / 60.0)::int as hours_lfy
    from spill_events e where e.organisation_id = (select id from org) group by e.asset_id
  ),
  -- Wales: the annual returns stand in for the years before the event record starts
  annual as (
    select s.asset_id,
      round(sum(s.spill_count))::int as spills_before,
      round(sum(s.total_duration_hours) filter (where s.year = (select y from lfy)))::int as hours_lfy
    from edm_annual_stats s, wales
    where wales.w and s.organisation_id = (select id from org) and s.asset_id is not null
      and s.year < extract(year from now())
    group by s.asset_id
  ),
  ds as (select asset_id, dry from dry_spill_summary(1, 0.25, null, 15, p_org)),
  works_days as (
    select a.sewage_system_id as sys, e.event_start::date as day
    from spill_events e join sewage_assets a on a.id = e.asset_id
    where a.organisation_id = (select id from org) and a.asset_type in ('sewage_treatment_works', 'storm_tank')
      and (e.duration_minutes is null or e.duration_minutes >= 15)
    group by a.sewage_system_id, e.event_start::date
  ),
  up as (
    select e.asset_id, a.sewage_system_id as sys, e.event_start::date as day
    from spill_events e join sewage_assets a on a.id = e.asset_id
    where a.organisation_id = (select id from org) and a.asset_type in ('combined_sewer_overflow', 'pumping_station')
      and a.asset_name !~ '(^| )STW[_ ]'
      and (e.duration_minutes is null or e.duration_minutes >= 15)
  ),
  pre as (
    select up.asset_id, count(*) filter (where wd.day is null)::int as pre_stw
    from up left join works_days wd on wd.sys = up.sys and wd.day = up.day group by up.asset_id
  ),
  snap as (
    select distinct on (asset_id) asset_id, coalesce(last_updated, captured_at) as lu
    from edm_snapshots where organisation_id = (select id from org) order by asset_id, captured_at desc
  ),
  metrics as (
    select b.id, b.asset_name, b.asset_unique_id, b.atype, b.sewage_system_id, b.edm_enabled,
      coalesce(s.total, 0) + coalesce(an.spills_before, 0) as total,
      coalesce(s.hours_lfy, an.hours_lfy, 0) as hours_lfy,
      coalesce(ds.dry, 0) as dry, coalesce(pre.pre_stw, 0) as pre_stw,
      case when snap.lu is null then null else round(extract(epoch from (now() - snap.lu)) / 3600.0, 1) end as feed_hours,
      -- Two EXISTS rather than one with an OR inside, so each can use an index (see header).
      (
        exists (
          select 1 from winep_actions w
          where w.asset_id = b.id
            and (w.completion_date is null or w.completion_date >= current_date)
        )
        or exists (
          select 1 from winep_asset_links l join winep_actions w on w.id = l.winep_action_id
          where l.asset_id = b.id
            and (w.completion_date is null or w.completion_date >= current_date)
        )
      ) as has_action
    from base b
    left join spills s on s.asset_id = b.id
    left join annual an on an.asset_id = b.id
    left join ds on ds.asset_id = b.id
    left join pre on pre.asset_id = b.id
    left join snap on snap.asset_id = b.id
  ),
  flags as (
    select m.*,
      case when m.total >= 800 then 5 when m.total >= 400 then 4 else 0 end as w_freq,
      case when m.hours_lfy >= 900 then 5 when m.hours_lfy >= 500 then 4 else 0 end as w_long,
      case when m.dry >= 15 then 5 when m.dry >= 5 then 3 else 0 end as w_dry,
      case when m.pre_stw >= 12 then 5 when m.pre_stw >= 4 then 3 else 0 end as w_prestw,
      case when m.edm_enabled and (m.feed_hours is null or m.feed_hours >= 12) then 2 else 0 end as w_feed
    from metrics m
  )
  select f.id, f.asset_name, f.asset_unique_id, f.atype, f.sewage_system_id, sy.name,
    f.total, f.hours_lfy, f.dry, f.pre_stw, f.feed_hours,
    f.w_freq, f.w_long, f.w_dry, f.w_prestw, f.w_feed,
    (f.w_freq + f.w_long + f.w_dry + f.w_prestw + f.w_feed) as weight, f.has_action
  from flags f left join sewage_systems sy on sy.id = f.sewage_system_id
  order by (f.w_freq + f.w_long + f.w_dry + f.w_prestw + f.w_feed) desc, f.total desc;
$function$;
