-- 0151: index the open ("ongoing", no end) spill rows.
--
-- The hourly EDM sync now calls close_superseded_spills(null) once per run, over every open row,
-- instead of once per river (which cost ~0.9 s a river and pushed the run past its time limit on
-- 11 Dec 2026). Without an index that call seq-scans all ~5.2M spill_events (~4.4 s); open rows
-- are a few thousand, so a partial index makes it a small index scan.

set local statement_timeout = '10min';

create index if not exists spill_events_open_idx
  on public.spill_events (asset_id, event_start)
  where ongoing and event_end is null;
