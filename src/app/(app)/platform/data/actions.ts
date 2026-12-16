"use server";

// Owner uploads of company spill files that can't be fetched by a job (src/lib/anglian.ts).

import { requireOwner } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { loadAnglianMonth, type AnglianLoadResult } from "@/lib/anglian";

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
