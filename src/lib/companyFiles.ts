// Company spill files too large to send to the server whole (Wessex's year-to-date file is ~10 MB, over
// the 1 MB server-action limit). The owner's browser reads the spreadsheet with this module and sends
// only the spills after the EA's records end, a batch at a time (platform/data/actions.ts).
// Client-safe: no server imports.

export type CompanyFile = {
  key: string;
  company: string;
  /** our overflow id prefix */
  prefix: string;
  /** spill_events.source */
  source: string;
  sheet: string;
  columns: { id: string; start: string; end: string };
  page: string;
  note: string;
};

export const COMPANY_FILES: Record<string, CompanyFile> = {
  wessex: {
    key: "wessex",
    company: "Wessex Water",
    prefix: "WXW",
    source: "wessex-ytd",
    sheet: "Discharge Times",
    columns: { id: "UNIQUE ID", start: "DISCHARGE START", end: "DISCHARGE END" },
    page: "https://corporate.wessexwater.co.uk/our-purpose/rivers-and-coastal-waters/storm-overflows",
    note:
      "Wessex publishes a year-to-date spreadsheet of every spill, updated monthly (\u201cStorm Overflow Event Duration " +
      "Monitoring Data 2026 Year to Date\u201d). Times are UTC; checked against the EA\u2019s September 2026 records, 115 of " +
      "116 sampled spills match to the minute. Wessex says the data is partially quality assured until its full checks " +
      "in early 2027.",
  },
};

export type FileSpill = { id: string; start: string; end: string | null };

/** A cell as a UTC instant. exceljs reads Excel dates as UTC wall-clock, which is what these files hold. */
function instant(v: unknown): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : new Date(Math.round(v.getTime() / 1000) * 1000).toISOString();
  if (typeof v === "string" && /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d/.test(v.trim())) {
    const d = new Date(`${v.trim().replace(" ", "T")}Z`);
    return Number.isNaN(d.getTime()) ? null : new Date(Math.round(d.getTime() / 1000) * 1000).toISOString();
  }
  return null;
}

/** Every spill in the file's spill sheet, times rounded to the second. */
export async function parseCompanyFile(buf: ArrayBuffer, cfg: CompanyFile): Promise<FileSpill[]> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as Parameters<typeof wb.xlsx.load>[0]);
  const ws = wb.worksheets.find((w) => w.name.trim().toLowerCase() === cfg.sheet.toLowerCase());
  if (!ws) throw new Error(`No "${cfg.sheet}" sheet in the file.`);
  let cols: { id: number; start: number; end: number } | null = null;
  const out: FileSpill[] = [];
  ws.eachRow((row) => {
    const vals = row.values as unknown[];
    if (!cols) {
      const h = Array.from(vals, (v) => String(v ?? "").trim().toUpperCase()); // row.values is sparse
      const id = h.indexOf(cfg.columns.id), start = h.indexOf(cfg.columns.start), end = h.indexOf(cfg.columns.end);
      if (id > 0 && start > 0 && end > 0) cols = { id, start, end };
      return;
    }
    const id = String(vals[cols.id] ?? "").trim().toUpperCase();
    const start = instant(vals[cols.start]);
    if (!id.startsWith(cfg.prefix) || !start) return;
    const end = instant(vals[cols.end]);
    out.push({ id, start, end: end && end > start ? end : null });
  });
  if (!cols) throw new Error(`No header row with ${Object.values(cfg.columns).join(", ")} in "${cfg.sheet}".`);
  return out;
}
