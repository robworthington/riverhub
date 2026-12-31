-- Overflows on a river that have been spilling for more than 14 days, with their own history before
-- this spill, so the pages can say whether that is usual there. 14 days matches run_data_checks.
create or replace function public.public_long_spills(p_org uuid)
 returns table(asset_id uuid, since timestamptz, past_long integer, longest_minutes integer, first_record timestamptz)
 language sql stable security definer set search_path to 'public', 'extensions'
as $function$
  select o.asset_id, o.since, h.past_long, h.longest_minutes, h.first_record
  from (
    select e.asset_id, min(e.event_start) as since
    from spill_events e join sewage_assets a on a.id = e.asset_id
    where e.ongoing and e.event_start < now() - interval '14 days' and a.organisation_id = p_org
    group by e.asset_id
  ) o
  cross join lateral (
    select count(*) filter (where e.duration_minutes >= 14 * 1440)::int as past_long,
      max(e.duration_minutes)::int as longest_minutes,
      min(e.event_start) as first_record
    from spill_events e where e.asset_id = o.asset_id and e.event_start < o.since
  ) h;
$function$;

grant execute on function public.public_long_spills(uuid) to anon, authenticated;
