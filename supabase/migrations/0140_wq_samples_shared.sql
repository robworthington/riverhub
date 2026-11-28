-- 0140: water-quality samples stored once, shared by every river that uses the sampling point (step 1 of 2).
--
-- ea_wq_samples keyed every row by river: a sampling point inside the bounding boxes of three rivers had
-- its whole record stored three times. On 28 Nov 2026 the table held 13.0M rows (9 GB with indexes, 80%
-- of the database) for about a third as many distinct samples.
--
-- * wq_samples: one row per sample (notation, determinand, sampled_at), the old columns minus
--   organisation_id. EA notations ("SW-...") and NRW notations ("S100009") never overlap, so the notation
--   alone identifies a point.
-- * wq_point_orgs: which rivers use which sampling points (organisation_id, notation). Membership is what
--   each river's importer chose (EA: the CaBA points in its bbox; NRW: points within 150 m of its outline).
-- * _wq_copy_org(): copies one river's rows from ea_wq_samples into the two tables (in hash buckets for big
--   rivers). Where two rivers hold the same sample, the most recently loaded copy wins. Dropped in 0141.
--
-- Step 2 (0141) renames ea_wq_samples to ea_wq_samples_old and recreates ea_wq_samples as a view over these
-- two tables with the same columns, so every function that reads it is unchanged.

create table if not exists public.wq_samples (
  id uuid primary key default gen_random_uuid(),
  notation text not null,
  site_label text,
  determinand text not null,
  unit text,
  result numeric,
  sampled_at timestamptz not null,
  sample_material text,
  purpose text,
  wb_name text,
  latitude double precision,
  longitude double precision,
  location geography(Point, 4326),
  source text,
  created_at timestamptz not null default now(),
  result_qualifier text,
  constraint wq_samples_key unique (notation, determinand, sampled_at)
);

create table if not exists public.wq_point_orgs (
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  notation text not null,
  primary key (organisation_id, notation)
);
create index if not exists wq_point_orgs_notation_idx on public.wq_point_orgs (notation);

-- Read access as before: a member reads their own river's samples. Writes go through the importers
-- (service role / postgres), which bypass RLS.
alter table public.wq_samples enable row level security;
alter table public.wq_point_orgs enable row level security;
drop policy if exists wq_point_orgs_read on public.wq_point_orgs;
create policy wq_point_orgs_read on public.wq_point_orgs for select
  using (organisation_id = (select current_org()));
drop policy if exists wq_samples_read on public.wq_samples;
create policy wq_samples_read on public.wq_samples for select
  using (exists (select 1 from public.wq_point_orgs m
                 where m.notation = wq_samples.notation and m.organisation_id = (select current_org())));
revoke all on public.wq_samples, public.wq_point_orgs from anon, authenticated;
grant select on public.wq_samples, public.wq_point_orgs to anon, authenticated;
grant all on public.wq_samples, public.wq_point_orgs to service_role;

create or replace function public._wq_copy_org(p_org uuid, p_bucket integer default 0, p_buckets integer default 1)
returns integer
language plpgsql
set search_path = public, extensions
set statement_timeout = '600s'
as $$
declare n integer;
begin
  insert into wq_point_orgs (organisation_id, notation)
  select distinct organisation_id, notation from ea_wq_samples
  where organisation_id = p_org and abs(hashtext(notation)) % p_buckets = p_bucket
  on conflict do nothing;

  insert into wq_samples (id, notation, site_label, determinand, unit, result, sampled_at, sample_material, purpose,
                          wb_name, latitude, longitude, location, source, created_at, result_qualifier)
  select id, notation, site_label, determinand, unit, result, sampled_at, sample_material, purpose,
         wb_name, latitude, longitude, location, source, created_at, result_qualifier
  from ea_wq_samples
  where organisation_id = p_org and abs(hashtext(notation)) % p_buckets = p_bucket
  on conflict (notation, determinand, sampled_at) do update set
    site_label = excluded.site_label, unit = excluded.unit, result = excluded.result,
    sample_material = excluded.sample_material, purpose = excluded.purpose, wb_name = excluded.wb_name,
    latitude = excluded.latitude, longitude = excluded.longitude, location = excluded.location,
    source = excluded.source, created_at = excluded.created_at, result_qualifier = excluded.result_qualifier
  where excluded.created_at > wq_samples.created_at;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public._wq_copy_org(uuid, integer, integer) from public, anon, authenticated;
