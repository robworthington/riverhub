-- refresh_river_neighbours(): index-accelerate the 60km "nearest rivers" computation.
--
-- The old version built one geography MultiPoint per river (all its outlets) in a CTE, then
-- self-joined with ST_DWithin(p1.g, p2.g, 60000). A CTE can't be indexed, so the planner ran a
-- 219x219 nested loop evaluating ST_DWithin between two whole outlet clouds each time — O(n^2) in
-- rivers and O(|A|x|B|) per pair. At 219 live rivers that overran the function's statement_timeout
-- (it capped at 60s), so a go-live/cron refresh_national_record could fail on the trailing neighbour
-- refresh (seen taking the River Tyne go-live into a retry, 8 Dec 2026).
--
-- Now the per-river geography goes into a temp table with a GiST index, so the ST_DWithin join is an
-- index-nested-loop: each river probes only the ~25 rivers whose bounding box is within 60km, then
-- pays the exact ST_Distance on those few. Distances and ranking are unchanged (same ST_Distance,
-- same ST_DWithin radius, same top-5 per river) — this is a pure performance change, ~60s+ -> ~4s.
-- statement_timeout raised 60s -> 120s for headroom as the platform keeps growing.
create or replace function public.refresh_river_neighbours()
 returns void
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
 set statement_timeout to '120s'
as $function$
begin
  delete from river_neighbours where true;   -- safeupdate: an API call rejects a DELETE with no WHERE

  drop table if exists _rn_og;
  create temp table _rn_og on commit drop as
    select o.id as org_id,
           ST_Collect(ST_SetSRID(ST_MakePoint(a.longitude, a.latitude), 4326))::geography as g
    from organisations o
    join sewage_assets a on a.organisation_id = o.id
    where o.river_slug is not null and a.latitude is not null and a.longitude is not null
    group by o.id;
  create index on _rn_og using gist (g);
  analyze _rn_og;

  insert into river_neighbours (org_id, neighbour_id, distance_m, rank)
  select org_id, neighbour_id, distance_m, rank
  from (
    select org_id, neighbour_id, distance_m,
           row_number() over (partition by org_id order by distance_m, neighbour_id) as rank
    from (
      select p1.org_id, p2.org_id as neighbour_id, ST_Distance(p1.g, p2.g)::int as distance_m
      from _rn_og p1
      join _rn_og p2 on p2.org_id <> p1.org_id and ST_DWithin(p1.g, p2.g, 60000)
    ) d
  ) r
  where rank <= 5;

  drop table if exists _rn_og;
end;
$function$;
