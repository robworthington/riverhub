-- Drop the old per-river samples table kept by 0141 after the swap to the shared wq_samples / wq_point_orgs
-- tables. The ea_wq_samples view had run cleanly since 29 Nov 2026 and nothing referenced the old table.
-- Frees about 9 GB. Applied to production 29 Nov 2026.
drop table if exists public.ea_wq_samples_old;
