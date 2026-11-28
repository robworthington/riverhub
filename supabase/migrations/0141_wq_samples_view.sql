-- 0141: switch ea_wq_samples to the shared tables (step 2 of 2; see 0140).
--
-- Every row of ea_wq_samples was copied into wq_samples / wq_point_orgs on 28 Nov 2026 (13.0M rows ->
-- 5.1M samples and 21,513 river-point links; a 1% sample of the old rows all found, and the seven
-- functions that take a river id gave identical results through the view on six rivers).
--
-- * ea_wq_samples (table) is renamed ea_wq_samples_old and kept until we're sure; drop it in a later
--   migration to free about 9 GB.
-- * ea_wq_samples is recreated as a view with the old columns, so the functions that read it are
--   unchanged. security_invoker: a direct read through the API sees wq_samples / wq_point_orgs under
--   their own RLS (a member reads their own river's samples, as before). The security-definer
--   functions read it as the owner, as before.
-- * The importers (import_ea_wq_samples.py, import_nrw_wq_samples.py) now write the two tables.
-- * wq_samples.location is a plain column here (the old one was generated): the importers set it.

alter table public.ea_wq_samples rename to ea_wq_samples_old;

create view public.ea_wq_samples with (security_invoker = true) as
select s.id, m.organisation_id, s.notation, s.site_label, s.determinand, s.unit, s.result, s.sampled_at,
       s.sample_material, s.purpose, s.wb_name, s.latitude, s.longitude, s.location, s.source, s.created_at,
       s.result_qualifier
from public.wq_samples s
join public.wq_point_orgs m on m.notation = s.notation;

revoke all on public.ea_wq_samples from anon, authenticated;
grant select on public.ea_wq_samples to anon, authenticated, service_role;

drop view if exists public._wq_view_test;
drop function if exists public._wq_copy_org(uuid, integer, integer);
