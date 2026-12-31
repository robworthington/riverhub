-- River pages timed out (3 s public limit) when a river's spills were not already in memory: the
-- board reads every spill on the river, and each one meant fetching its row from the table.
-- Carry the two columns those queries need in the index, so they read the index alone.
-- Loughor: about 350 index pages instead of 1,810 table pages plus the index.
set local statement_timeout = '10min';
set local lock_timeout = '10s';

create index if not exists spill_events_asset_start_cover_idx
  on public.spill_events (asset_id, event_start) include (event_end, duration_minutes);

-- Same key as the new index and as the unique constraint, so nothing needs it any more.
drop index if exists public.spill_events_asset_id_event_start_idx;

-- Index-only reads rely on vacuum keeping up; the default waits for about 1 million changed rows.
alter table public.spill_events set (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_insert_scale_factor = 0.02
);
