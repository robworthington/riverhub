"use client";

// In-browser upload of a large company spill file (src/lib/companyFiles.ts): the spreadsheet is read
// here and only spills after the EA's records end go to the server, 3,000 at a time.

import { useState } from "react";
import { COMPANY_FILES, parseCompanyFile, type FileSpill } from "@/lib/companyFiles";
import { companyUploadBatch, companyUploadClear, companyUploadFinish, companyUploadStart } from "@/app/(app)/platform/data/actions";

const BATCH = 3000;
const n = (x: number) => x.toLocaleString("en-GB");
const day = (iso: string) => iso.slice(0, 10);

type Checked = { file: string; total: number; after: FileSpill[]; cutoff: string; onPages: number; notOnPages: number; last: string };

export function CompanyFileUpload({ companyKey }: { companyKey: string }) {
  const cfg = COMPANY_FILES[companyKey];
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function check(): Promise<Checked | null> {
    if (!file) { setError("Choose the .xlsx file first."); return null; }
    setError(null); setDone(null); setBusy("Reading the spreadsheet (a 10 MB file takes a little while)…");
    try {
      const all = await parseCompanyFile(await file.arrayBuffer(), cfg);
      setBusy("Checking against Clear Rivers…");
      const res = await companyUploadStart(cfg.key, [...new Set(all.map((s) => s.id))]);
      if (!res.ok) throw new Error(res.error);
      const after = all.filter((s) => s.start > res.value.cutoff);
      const last = all.reduce((m, s) => (s.start > m ? s.start : m), "");
      const c = { file: file.name, total: all.length, after, cutoff: res.value.cutoff, onPages: res.value.onPages, notOnPages: res.value.notOnPages, last };
      setChecked(c);
      return c;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function load() {
    const c = checked && checked.file === file?.name ? checked : await check();
    if (!c) return;
    if (!c.after.length) { setError("Nothing in the file starts after the EA's records end, so there is nothing to load."); return; }
    setError(null);
    try {
      const to = new Date(Date.parse(c.last) + 1000).toISOString();
      setBusy("Clearing the previous copy…");
      const cleared = await companyUploadClear(cfg.key, c.cutoff, to);
      if (!cleared.ok) throw new Error(cleared.error);
      let written = 0, feed = 0;
      for (let i = 0; i < c.after.length; i += BATCH) {
        setBusy(`Loading ${n(Math.min(i + BATCH, c.after.length))} of ${n(c.after.length)}…`);
        const r = await companyUploadBatch(cfg.key, c.after.slice(i, i + BATCH), c.cutoff);
        if (!r.ok) throw new Error(`${r.error} (after ${n(written)} written; load the file again to finish)`);
        written += r.value.written; feed += r.value.feedCopiesRemoved;
      }
      const fin = await companyUploadFinish(cfg.key, c.cutoff);
      setDone(`Loaded ${n(written)} spills on river pages (${day(c.cutoff)} to ${day(c.last)}). Replaced ${n(cleared.value)} from the previous copy; removed ${n(feed)} live-feed copies${fin.ok ? "" : `; ${fin.error}`}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input type="file" accept=".xlsx" className="text-sm" aria-label={`${cfg.company} file`}
          onChange={(e) => { setFile(e.target.files?.[0] ?? null); setChecked(null); setDone(null); setError(null); }} />
        <button type="button" onClick={check} disabled={!!busy || !file} className="btn-secondary py-1 text-sm">Check file</button>
        <button type="button" onClick={load} disabled={!!busy || !file} className="btn py-1 text-sm">Load</button>
      </div>
      {busy && <p className="text-sm text-gray-600" aria-live="polite">{busy}</p>}
      {error && <p className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      {checked && !done && (
        <div className="rounded border border-gray-200 bg-gray-50 px-3 py-2 text-sm">
          <p className="font-semibold">{checked.file}: checked, nothing loaded</p>
          <ul className="mt-1 list-disc pl-5">
            <li>{n(checked.total)} spills in the file, the last starting {day(checked.last)}.</li>
            <li>{n(checked.after.length)} start after the EA&rsquo;s records end ({day(checked.cutoff)}).</li>
            <li>{n(checked.onPages)} of the file&rsquo;s overflows have a river page; {n(checked.notOnPages)} don&rsquo;t.</li>
          </ul>
        </div>
      )}
      {done && <p className="rounded border border-green-200 bg-green-50 px-3 py-2 text-sm">{done}</p>}
    </div>
  );
}
