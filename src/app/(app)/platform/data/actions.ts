"use server";

// Owner uploads of company spill files that can't be fetched by a job (src/lib/anglian.ts,
// src/lib/companyFiles.ts).

import { requireOwner } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { loadAnglianMonth, type AnglianLoadResult } from "@/lib/anglian";
import { COMPANY_FILES, type FileSpill } from "@/lib/companyFiles";
import { clearWindow, finishLoad, loadBatch, matchIds, officialCutoff, type BatchResult, type OverflowMatch } from "@/lib/companyLoad";

export type UploadState = { result?: AnglianLoadResult; preview?: boolean; error?: string; file?: string } | null;

const MAX_BYTES = 900_000; // under the 1 MB server-action body limit; Anglian's monthly files are ~80–200 KB

export async function uploadAnglianMonth(_prev: UploadState, form: FormData): Promise<UploadState> {
  await requireOwner();
  const file = form.get("file");
  const preview = form.get("mode") === "preview";
  if (!(file instanceof File) || file.size === 0) return { error: "Choose Anglian's monthly .xlsx file." };
  if (!file.name.toLowerCase().endsWith(".xlsx")) return { error: "That isn't an .xlsx file.", file: file.name };
  if (file.size > MAX_BYTES) return { error: "That file is larger than any monthly file so far (over 900 KB).", file: file.name };
  try {
    const result = await loadAnglianMonth(createAdminClient(), await file.arrayBuffer(), { dryRun: preview });
    return { result, preview, file: file.name };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), file: file.name };
  }
}

// --- In-browser uploads of large company files (companyFiles.ts / companyLoad.ts) ---


type Step<T> = { ok: true; value: T } | { ok: false; error: string };
const step = async <T>(fn: () => Promise<T>): Promise<Step<T>> => {
  try { return { ok: true, value: await fn() }; } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
};
const cfgFor = (key: string) => {
  const cfg = COMPANY_FILES[key];
  if (!cfg) throw new Error(`Unknown company file "${key}".`);
  return cfg;
};
const MAX_BATCH = 4000;

/** Where the EA's records end for this company, and how many of the file's overflows have a river page. */
export async function companyUploadStart(key: string, ids: string[]): Promise<Step<{ cutoff: string } & OverflowMatch>> {
  await requireOwner();
  return step(async () => {
    const cfg = cfgFor(key);
    const db = createAdminClient();
    const cutoff = await officialCutoff(db, cfg.prefix);
    const { match } = await matchIds(db, [...new Set(ids.filter((i) => i.startsWith(cfg.prefix)))].slice(0, 5000));
    return { cutoff, ...match };
  });
}

/** Clear this company's uploaded rows between the cutoff and the file's last spill. */
export async function companyUploadClear(key: string, from: string, to: string): Promise<Step<number>> {
  await requireOwner();
  return step(() => clearWindow(createAdminClient(), cfgFor(key), from, to));
}

export async function companyUploadBatch(key: string, spills: FileSpill[], cutoff: string): Promise<Step<BatchResult>> {
  await requireOwner();
  return step(async () => {
    if (spills.length > MAX_BATCH) throw new Error(`Batches are at most ${MAX_BATCH} spills.`);
    return loadBatch(createAdminClient(), cfgFor(key), spills, cutoff);
  });
}

export async function companyUploadFinish(key: string, cutoff: string): Promise<Step<number>> {
  await requireOwner();
  return step(() => finishLoad(createAdminClient(), cfgFor(key), cutoff));
}
