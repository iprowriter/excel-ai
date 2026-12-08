import XLSX from "xlsx";
import type { ExcelRow, Issue } from "../types";

/** A table extracted from one worksheet, before typing. */
export interface ParsedSheet {
  name: string;
  /** Spreadsheet row number (1-based) of the header row. */
  headerRow: number;
  headers: string[];
  rows: ExcelRow[];
  /** Spreadsheet row number of each entry in `rows`. */
  rowNumbers: number[];
  /** Things we changed while extracting: skipped title rows, unmerged cells, a dropped totals row. */
  notes: Issue[];
}

export class WorkbookError extends Error {}

const HEADER_SCAN_ROWS = 10;
const HEADER_STRING_SHARE = 0.6;
const TOTALS = /^(grand\s+)?totals?\b/i;

export function readWorkbook(buffer: Buffer): XLSX.WorkBook {
  try {
    // cellDates: real date cells come back as Date objects instead of serial numbers.
    return XLSX.read(buffer, { type: "buffer", cellDates: true });
  } catch {
    throw new WorkbookError("That file could not be read as an Excel workbook.");
  }
}

function isBlank(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "");
}

function isTextCell(v: unknown): boolean {
  return typeof v === "string" && v.trim() !== "";
}

function rowIsBlank(row: unknown[]): boolean {
  return row.every(isBlank);
}

/**
 * The header is the first row (of the top 10) where at least 60% of the table's columns hold text
 * and the next non-blank row is not all text. Falls back to the first non-blank row.
 */
export function detectHeaderRow(aoa: unknown[][], width: number): number {
  const firstNonBlank = aoa.findIndex((r) => !rowIsBlank(r));
  if (firstNonBlank === -1) return -1;
  const limit = Math.min(aoa.length, firstNonBlank + HEADER_SCAN_ROWS);
  for (let i = firstNonBlank; i < limit; i++) {
    const row = aoa[i];
    if (rowIsBlank(row)) continue;
    const textCells = row.filter(isTextCell).length;
    if (textCells / width < HEADER_STRING_SHARE) continue;
    const next = aoa.slice(i + 1).find((r) => !rowIsBlank(r));
    if (!next) continue;
    const nextHasNonText = next.some((v) => !isBlank(v) && !isTextCell(v));
    if (nextHasNonText) return i;
  }
  return firstNonBlank;
}

function uniqueHeaders(raw: unknown[], width: number): string[] {
  const seen = new Map<string, number>();
  const headers: string[] = [];
  for (let j = 0; j < width; j++) {
    const base = isBlank(raw[j]) ? `Column ${j + 1}` : String(raw[j]).trim();
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    headers.push(n === 1 ? base : `${base} (${n})`);
  }
  return headers;
}

export function parseSheet(ws: XLSX.WorkSheet, name: string): ParsedSheet {
  const empty: ParsedSheet = { name, headerRow: 1, headers: [], rows: [], rowNumbers: [], notes: [] };
  if (!ws["!ref"]) return empty;
  const range = XLSX.utils.decode_range(ws["!ref"]);

  const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: null, blankrows: true, raw: true });
  if (aoa.length === 0) return empty;
  // Trailing empty columns don't count towards the width.
  const width = Math.max(
    0,
    ...aoa.map((r) => {
      let w = r.length;
      while (w > 0 && isBlank(r[w - 1])) w--;
      return w;
    })
  );
  if (width === 0) return empty;

  const headerIdx = detectHeaderRow(aoa, width);
  const notes: Issue[] = [];

  const firstNonBlank = aoa.findIndex((r) => !rowIsBlank(r));
  if (headerIdx > firstNonBlank) {
    const title = aoa[firstNonBlank].find(isTextCell);
    notes.push({
      kind: "title-rows",
      severity: "info",
      columns: [],
      message: `Skipped ${headerIdx - firstNonBlank} row(s) above the header${title ? ` ("${String(title).trim()}")` : ""}.`,
    });
  }

  // Unmerge: copy each merged range's value into every cell it covers, from the header down.
  // Ranges above the header (titles) are left alone so they can't look like a header row.
  const merges = (ws["!merges"] ?? []).filter((m) => m.s.r - range.s.r >= headerIdx);
  for (const m of merges) {
    const value = aoa[m.s.r - range.s.r]?.[m.s.c - range.s.c] ?? null;
    for (let r = m.s.r; r <= m.e.r; r++) {
      for (let c = m.s.c; c <= m.e.c; c++) {
        const row = aoa[r - range.s.r];
        if (row) row[c - range.s.c] = value;
      }
    }
  }
  if (merges.length > 0) {
    notes.push({
      kind: "merged-cells",
      severity: "info",
      columns: [],
      message: `${merges.length} merged cell range(s) were unmerged; each cell got the merged value.`,
    });
  }

  const headers = uniqueHeaders(aoa[headerIdx], width);
  const rows: ExcelRow[] = [];
  const rowNumbers: number[] = [];
  for (let i = headerIdx + 1; i < aoa.length; i++) {
    const raw = aoa[i];
    if (rowIsBlank(raw)) continue;
    const row: ExcelRow = {};
    headers.forEach((h, j) => {
      row[h] = raw[j] ?? null;
    });
    rows.push(row);
    rowNumbers.push(range.s.r + i + 1);
  }

  // A final "Total" row would double every sum, so it's excluded.
  if (rows.length > 1) {
    const last = rows[rows.length - 1];
    const firstText = Object.values(last).find(isTextCell);
    if (typeof firstText === "string" && TOTALS.test(firstText.trim())) {
      const rowNumber = rowNumbers[rowNumbers.length - 1];
      rows.pop();
      rowNumbers.pop();
      notes.push({
        kind: "totals-row",
        severity: "info",
        columns: [],
        message: `Row ${rowNumber} ("${firstText.trim()}") looks like a totals row and was excluded from the analysis.`,
        rows: [rowNumber],
      });
    }
  }

  // Drop columns with no header text and no data.
  const keep = headers.filter((h, j) => !(isBlank(aoa[headerIdx][j]) && rows.every((r) => isBlank(r[h]))));
  if (keep.length !== headers.length) {
    for (const row of rows) for (const h of headers) if (!keep.includes(h)) delete row[h];
  }

  return { name, headerRow: range.s.r + headerIdx + 1, headers: keep, rows, rowNumbers, notes };
}

export function parseWorkbook(wb: XLSX.WorkBook): ParsedSheet[] {
  return wb.SheetNames.map((name) => parseSheet(wb.Sheets[name], name));
}

/** The first sheet with data, or `requested` when it exists and has data. */
export function pickSheet(sheets: ParsedSheet[], requested?: string): ParsedSheet {
  if (requested) {
    const match = sheets.find((s) => s.name === requested);
    if (!match) throw new WorkbookError(`There is no sheet named "${requested}".`);
    if (match.rows.length === 0) throw new WorkbookError(`Sheet "${requested}" is empty.`);
    return match;
  }
  const first = sheets.find((s) => s.rows.length > 0);
  if (!first) throw new WorkbookError("Every sheet in this workbook is empty.");
  return first;
}
