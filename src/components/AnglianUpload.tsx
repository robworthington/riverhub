"use client";

import { useActionState } from "react";
import { uploadAnglianMonth, type UploadState } from "@/app/(app)/platform/data/actions";

const n = (x: number | null | undefined) => (x == null ? "–" : x.toLocaleString("en-GB"));

export function AnglianUpload() {
  const [state, action, pending] = useActionState<UploadState, FormData>(uploadAnglianMonth, null);
  const r = state?.result;
  return (
    <div className="space-y-3">
      <form action={action} className="flex flex-wrap items-center gap-2">
        <input type="file" name="file" accept=".xlsx" required className="text-sm" aria-label="Anglian monthly file" />
        <button name="mode" value="preview" disabled={pending} className="btn-secondary py-1 text-sm">Check file</button>
        <button name="mode" value="load" disabled={pending} className="btn py-1 text-sm">Load</button>
        {pending && <span className="text-sm text-gray-600">Working…</span>}
      </form>
      {state?.error && (
        <p className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {state.file ? `${state.file}: ` : ""}{state.error}
        </p>
      )}
      {r && (
        <div className={`rounded border px-3 py-2 text-sm ${r.errors.length ? "border-amber-200 bg-amber-50" : "border-green-200 bg-green-50"}`}>
          <p className="font-semibold">
            {state?.file} — {r.month}: {state?.preview ? "checked, nothing loaded" : r.errors.length ? "loaded with problems" : "loaded"}
          </p>
          <ul className="mt-1 list-disc pl-5">
            <li>{n(r.rows)} spills in the file; {n(r.spills)} start after the EA&rsquo;s records end ({r.cutoff?.slice(0, 10)}).</li>
            <li>{n(r.matched)} on overflows with a river page{r.unmatchedOutlets ? `; ${n(r.unmatchedOutlets)} overflows have no page` : ""}.</li>
            {!state?.preview && (
              <li>
                Written {n(r.written)}; replaced from an earlier copy {n(r.replacedRemoved)}; live-feed copies removed {n(r.feedOverlapsRemoved)}.
              </li>
            )}
          </ul>
          {r.errors.length > 0 && <p className="mt-1 text-amber-900">{r.errors.join(" · ")}</p>}
        </div>
      )}
    </div>
  );
}
