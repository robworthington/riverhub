-- 0159: the support-operator role helpers, and repoint the L2 platform gates to it.
-- See SUPPORT-OPERATOR-ROLE-SPEC.md. Role hierarchy:
--   owner     — everything (L1 data/go-live + L2 + moderation + data writes)
--   operator  — L2 platform (create/attach/invite groups) + community moderation; NOT go-live, NOT data
--   moderator — community moderation only (adopt-a-river queue, photo reports)
-- platform_set_live() is deliberately left owner-only (going live on an unverified river is the trap
-- scripts/verify-river.sh guards).

-- is_site_operator(): owner or operator — the L2 platform surface.
create or replace function public.is_site_operator() returns boolean
language sql stable security definer set search_path = public, extensions as $$
  select exists (
    select 1 from site_roles s join profiles p on p.id = s.profile_id
    where s.profile_id = auth.uid() and s.role in ('owner', 'operator') and p.active)
$$;

create or replace function public.require_site_operator() returns void
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  if not is_site_operator() then raise exception 'not_operator'; end if;
end $$;

-- Operators also do community moderation (adopt-a-river queue + photo reports). Previously this matched
-- ANY site_roles row; now it is explicit and includes operator.
create or replace function public.is_site_moderator() returns boolean
language sql stable security definer set search_path = public, extensions as $$
  select exists (
    select 1 from site_roles s join profiles p on p.id = s.profile_id
    where s.profile_id = auth.uid() and s.role in ('owner', 'moderator', 'operator') and p.active)
$$;

revoke execute on function public.is_site_operator() from public, anon;
grant execute on function public.is_site_operator() to authenticated;
revoke execute on function public.require_site_operator() from public, anon;
grant execute on function public.require_site_operator() to authenticated;

-- ---- repoint the six L2 platform functions from require_site_owner() to require_site_operator() ----

create or replace function public.platform_rivers()
returns table (org_id uuid, river_slug text, river_name text, region text, company_name text, live boolean,
               steward text, overflows integer, monitors integer, reporting integer, has_spills boolean,
               has_ea_wq boolean, record_refreshed_at timestamptz, groups jsonb, pending_adoptions integer)
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  perform require_site_operator();
  return query
  select o.id, o.river_slug, coalesce(o.river_name, o.name), o.region, o.company_name, o.live, o.steward::text,
         x.overflows, x.monitors, x.reporting,
         exists (select 1 from spill_events s where s.organisation_id = o.id),
         exists (select 1 from ea_wq_stats w where w.organisation_id = o.id),
         x.record_refreshed_at,
         coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'slug', g.slug) order by g.name)
                   from group_rivers gr join groups g on g.id = gr.group_id
                   where gr.organisation_id = o.id), '[]'::jsonb),
         (select count(*)::int from adoption_requests a where a.organisation_id = o.id and a.status = 'pending')
  from organisations o
  left join national_river_rollup x on x.org_id = o.id
  where o.river_slug is not null
  order by o.region nulls last, coalesce(o.river_name, o.name);
end $$;

create or replace function public.platform_groups()
returns table (id uuid, name text, slug text, status text, results_need_approval boolean, rivers jsonb,
               leads text[], members integer, open_invites integer, created_at timestamptz)
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  perform require_site_operator();
  return query
  select g.id, g.name, g.slug, g.status, g.results_need_approval,
         coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'name', coalesce(o.river_name, o.name),
                                                       'slug', o.river_slug, 'live', o.live) order by o.river_name)
                   from group_rivers gr join organisations o on o.id = gr.organisation_id
                   where gr.group_id = g.id), '[]'::jsonb),
         coalesce((select array_agg(coalesce(p.full_name, 'unnamed') order by p.full_name)
                   from group_members m join profiles p on p.id = m.profile_id
                   where m.group_id = g.id and m.status = 'active' and m.base_role = 'lead'), '{}'),
         (select count(*)::int from group_members m where m.group_id = g.id and m.status = 'active'),
         (select count(*)::int from invitations i where i.group_id = g.id and i.accepted_at is null
            and i.cancelled_at is null and i.expires_at > now()),
         g.created_at
  from groups g
  order by g.name;
end $$;

create or replace function public.platform_create_group(p_name text, p_slug text, p_website text, p_org uuid default null)
returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare v_id uuid; v_slug text := lower(trim(p_slug));
begin
  perform require_site_operator();
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'name_required'; end if;
  if v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(v_slug) > 60 then raise exception 'bad_slug'; end if;
  if exists (select 1 from groups where slug = v_slug) then raise exception 'slug_taken'; end if;
  insert into groups (name, slug, website_url)
  values (trim(p_name), v_slug, nullif(trim(p_website), ''))
  returning id into v_id;
  if p_org is not null then
    insert into group_rivers (group_id, organisation_id) values (v_id, p_org);
    perform sync_river_steward(p_org);
  end if;
  return v_id;
end $$;

create or replace function public.platform_attach(p_group uuid, p_org uuid) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform require_site_operator();
  insert into group_rivers (group_id, organisation_id) values (p_group, p_org) on conflict do nothing;
  perform sync_river_steward(p_org);
end $$;

create or replace function public.platform_detach(p_group uuid, p_org uuid) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform require_site_operator();
  delete from group_rivers where group_id = p_group and organisation_id = p_org;
  if not found then raise exception 'not_attached'; end if;
  perform sync_river_steward(p_org);
end $$;

-- platform_invite: owner gate → operator gate (the moderator branch still covers pure moderators
-- approving the first lead of a group with none).
create or replace function public.platform_invite(p_group uuid, p_org uuid, p_email text, p_full_name text,
                                       p_base_role public.base_role default 'lead')
returns text
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_email text := lower(trim(p_email));
  v_token text := encode(gen_random_bytes(24), 'hex');
begin
  if not (is_site_operator()
          or (is_site_moderator() and p_base_role = 'lead'
              and not exists (select 1 from group_members where group_id = p_group and base_role = 'lead' and status = 'active'))) then
    raise exception 'not_allowed';
  end if;
  if not exists (select 1 from group_rivers where group_id = p_group and organisation_id = p_org) then
    raise exception 'not_attached';
  end if;
  if exists (select 1 from group_members m join auth.users u on u.id = m.profile_id
             where m.group_id = p_group and m.status = 'active' and lower(u.email) = v_email) then
    raise exception 'already_member';
  end if;
  update invitations set cancelled_at = now()
   where group_id = p_group and email = v_email and accepted_at is null and cancelled_at is null;
  insert into invitations (group_id, organisation_id, email, full_name, base_role, tasks, token_hash, expires_at, invited_by)
  values (p_group, p_org, v_email, nullif(trim(p_full_name), ''), p_base_role,
          case p_base_role when 'lead' then all_tasks() else default_tasks(p_base_role) end,
          invite_token_hash(v_token), now() + interval '14 days', auth.uid());
  return v_token;
end $$;

notify pgrst, 'reload schema';
