-- National and district totals: count each overflow and each WINEP action once.
--
-- national_home() and national_districts() summed the per-river rows in national_river_rollup, so an
-- overflow on two river pages (same asset_unique_id under two organisations) was counted twice, and
-- WINEP actions were counted once per sheet row per river (8,553 rows for 5,763 actions on 29 Nov 2026;
-- company-wide actions such as DCWW101582a sit on 36 rivers).
--
-- * national_asset_record / national_asset_live: one row per (river, overflow), filled by
--   refresh_national_record() and refresh_national_live() alongside the per-river rollup.
-- * national_home() and national_districts() count distinct asset_unique_id over those rows, taking one
--   river's figures for a shared overflow; WINEP totals count distinct action_id.
-- * The per-river WINEP figures in national_river_rollup now count actions, not sheet rows.
-- After applying, run refresh_national_record(1, id) for every river and refresh_national_live() once to
-- fill the new tables.

create table if not exists public.national_asset_record (
  org_id     uuid not null references public.organisations(id) on delete cascade,
  asset_uid  text not null,
  gap        boolean not null default false,
  dry        integer not null default 0,
  hours_lfy  integer not null default 0,
  pre_stw    integer not null default 0,
  baseline   integer,
  latest     integer,
  primary key (org_id, asset_uid)
);
create index if not exists national_asset_record_uid on public.national_asset_record (asset_uid);

create table if not exists public.national_asset_live (
  org_id     uuid not null references public.organisations(id) on delete cascade,
  asset_uid  text not null,
  monitored  boolean not null default false,
  spilling   boolean not null default false,
  stopped    boolean not null default false,
  reporting  boolean not null default false,
  primary key (org_id, asset_uid)
);
create index if not exists national_asset_live_uid on public.national_asset_live (asset_uid);

alter table public.national_asset_record enable row level security;
alter table public.national_asset_live enable row level security;
revoke all on public.national_asset_record, public.national_asset_live from anon, authenticated;

create or replace function public.refresh_national_record(p_limit integer default 12, p_org uuid default null)
returns integer language plpgsql security definer
set search_path to 'public', 'extensions' set statement_timeout to '120s'
as $function$
declare r record; n integer := 0;
begin
  perform assign_river_districts(false);
  for r in
    select o.id
    from organisations o left join national_river_rollup x on x.org_id = o.id
    where o.river_slug is not null and (p_org is null or o.id = p_org)
    order by x.record_refreshed_at nulls first, o.id
    limit case when p_org is null then greatest(p_limit, 0) else 1 end
  loop
    drop table if exists _nr_prob;
    drop table if exists _nr_red;
    create temp table _nr_prob on commit drop as
      select p.asset_id, (p.weight > 0 and not p.has_action) as gap, p.dry, p.hours_lfy, p.pre_stw
      from public_spills_problems(r.id) p;
    create temp table _nr_red on commit drop as
      select rr.asset_id, rr.baseline, rr.latest from public_spills_reduction(r.id) rr;

    insert into national_river_rollup as t
      (org_id, overflows, gaps, dry, hours_lfy, baseline, latest, pre_stw, winep_actions, winep_due_2030,
       record_refreshed_at, refreshed_at)
    select r.id, prob.overflows, prob.gaps, prob.dry, prob.hours_lfy,
           red.baseline, red.latest, prob.pre_stw, wp.actions, wp.due_2030, now(), now()
    from (select count(*)::int as overflows,
                 count(*) filter (where p.gap)::int as gaps,
                 coalesce(sum(p.dry), 0)::int as dry,
                 coalesce(sum(p.hours_lfy), 0)::int as hours_lfy,
                 coalesce(sum(p.pre_stw), 0)::int as pre_stw
          from _nr_prob p) prob,
         (select coalesce(sum(rr.baseline), 0)::int as baseline, coalesce(sum(rr.latest), 0)::int as latest
          from _nr_red rr) red,
         (select count(distinct w.action_id)::int as actions,
                 count(distinct w.action_id) filter (where w.completion_date <= date '2030-03-31')::int as due_2030
          from winep_actions w where w.organisation_id = r.id) wp
    on conflict (org_id) do update set
      overflows           = excluded.overflows,
      gaps                = excluded.gaps,
      dry                 = excluded.dry,
      hours_lfy           = excluded.hours_lfy,
      baseline            = excluded.baseline,
      latest              = excluded.latest,
      pre_stw             = excluded.pre_stw,
      winep_actions       = excluded.winep_actions,
      winep_due_2030      = excluded.winep_due_2030,
      record_refreshed_at = excluded.record_refreshed_at,
      refreshed_at        = excluded.refreshed_at;

    delete from national_asset_record where org_id = r.id;
    insert into national_asset_record (org_id, asset_uid, gap, dry, hours_lfy, pre_stw, baseline, latest)
    select r.id, a.asset_unique_id, bool_or(p.gap), max(coalesce(p.dry, 0)), max(coalesce(p.hours_lfy, 0)),
           max(coalesce(p.pre_stw, 0)), max(rr.baseline), max(rr.latest)
    from _nr_prob p
    join sewage_assets a on a.id = p.asset_id
    left join _nr_red rr on rr.asset_id = p.asset_id
    where a.asset_unique_id is not null
    group by a.asset_unique_id;

    drop table if exists _nr_prob;
    drop table if exists _nr_red;
    n := n + 1;
  end loop;

  delete from national_river_rollup x
  where not exists (select 1 from organisations o where o.id = x.org_id and o.river_slug is not null);
  delete from national_asset_record x
  where not exists (select 1 from organisations o where o.id = x.org_id and o.river_slug is not null);
  perform refresh_river_neighbours();
  return n;
end $function$;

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

  delete from national_asset_live;
  insert into national_asset_live (org_id, asset_uid, monitored, spilling, stopped, reporting)
  select org_id, asset_uid, bool_or(monitored), bool_or(spilling), bool_or(stopped), bool_or(reporting)
  from _nl where asset_uid is not null
  group by org_id, asset_uid;

  drop table if exists _nl;
  return n;
end $function$;

create or replace function public.national_home()
returns table (rivers integer, overflows integer, gaps integer, dry integer, hours_lfy integer,
               baseline_spills integer, latest_spills integer, pre_stw integer, spilling_now integer,
               rivers_spilling integer, stopped_48h integer, monitors integer, reporting integer,
               live_as_of timestamp with time zone, winep_actions integer, winep_due_2030 integer,
               bathing_waters integer, shellfish_waters integer, overflows_to_bathing integer)
language sql stable security definer
set search_path to 'public', 'extensions' set statement_timeout to '30s'
as $function$
  with live_orgs as (
    select o.id from organisations o where o.live and o.river_slug is not null
  ),
  -- one row per overflow: a shared overflow takes the first river's figures
  rec as (
    select distinct on (x.asset_uid) x.*
    from national_asset_record x join live_orgs lo on lo.id = x.org_id
    order by x.asset_uid, x.org_id
  ),
  lv as (
    select x.asset_uid, bool_or(x.monitored) as monitored, bool_or(x.spilling) as spilling,
           bool_or(x.stopped) as stopped, bool_or(x.reporting) as reporting
    from national_asset_live x join live_orgs lo on lo.id = x.org_id
    group by x.asset_uid
  ),
  r as (
    select (select count(*) from live_orgs)::int as rivers,
           count(*)::int as overflows,
           count(*) filter (where gap)::int as gaps,
           coalesce(sum(dry), 0)::int as dry,
           coalesce(sum(hours_lfy), 0)::int as hours_lfy,
           coalesce(sum(baseline), 0)::int as baseline_spills,
           coalesce(sum(latest), 0)::int as latest_spills,
           coalesce(sum(pre_stw), 0)::int as pre_stw
    from rec
  ),
  l as (
    select count(*) filter (where spilling)::int as spilling_now,
           count(*) filter (where stopped)::int as stopped_48h,
           count(*) filter (where monitored)::int as monitors,
           count(*) filter (where reporting)::int as reporting
    from lv
  ),
  rv as (
    select count(*) filter (where x.spilling_now > 0)::int as rivers_spilling,
           max(x.live_as_of) as live_as_of
    from live_orgs lo join national_river_rollup x on x.org_id = lo.id
  ),
  wp as (
    select count(distinct w.action_id)::int as winep_actions,
           count(distinct w.action_id) filter (where w.completion_date <= date '2030-03-31')::int as winep_due_2030
    from winep_actions w join live_orgs lo on lo.id = w.organisation_id
  ),
  w as (
    select count(distinct a.bathing_water) filter (where nullif(trim(a.bathing_water), '') is not null
                                                  and a.bathing_water not ilike 'not applicable%')::int as bathing_waters,
           count(distinct a.shellfish_water) filter (where nullif(trim(a.shellfish_water), '') is not null
                                                    and a.shellfish_water not ilike 'not applicable%')::int as shellfish_waters,
           count(distinct a.asset_unique_id) filter (where nullif(trim(a.bathing_water), '') is not null
                                                       and a.bathing_water not ilike 'not applicable%')::int as overflows_to_bathing
    from sewage_assets a
    join live_orgs lo on lo.id = a.organisation_id
  )
  select r.rivers, r.overflows, r.gaps, r.dry, r.hours_lfy, r.baseline_spills, r.latest_spills, r.pre_stw,
         l.spilling_now, rv.rivers_spilling, l.stopped_48h, l.monitors, l.reporting, rv.live_as_of,
         wp.winep_actions, wp.winep_due_2030, w.bathing_waters, w.shellfish_waters, w.overflows_to_bathing
  from r, l, rv, wp, w;
$function$;

create or replace function public.national_districts()
returns table (slug text, name text, rivers integer, overflows integer, gaps integer, dry integer, companies text[])
language sql stable security definer
set search_path to 'public', 'extensions' set statement_timeout to '30s'
as $function$
  with lo as (
    select o.id, o.rbd_id, o.company_name from organisations o where o.live and o.river_slug is not null
  ),
  -- one row per overflow per district
  rec as (
    select distinct on (lo.rbd_id, x.asset_uid) lo.rbd_id, x.gap, x.dry
    from national_asset_record x join lo on lo.id = x.org_id
    order by lo.rbd_id, x.asset_uid, x.org_id
  ),
  agg as (
    select rbd_id, count(*)::int as overflows, count(*) filter (where gap)::int as gaps,
           coalesce(sum(dry), 0)::int as dry
    from rec group by rbd_id
  ),
  riv as (
    select rbd_id, count(*)::int as rivers,
           array_agg(distinct company_name order by company_name) filter (where company_name is not null) as companies
    from lo group by rbd_id
  )
  select d.slug, d.name,
         coalesce(riv.rivers, 0),
         coalesce(agg.overflows, 0),
         coalesce(agg.gaps, 0),
         coalesce(agg.dry, 0),
         coalesce(riv.companies, '{}')
  from river_basin_districts d
  left join riv on riv.rbd_id = d.id
  left join agg on agg.rbd_id = d.id
  order by coalesce(riv.rivers, 0) desc, d.name;
$function$;
