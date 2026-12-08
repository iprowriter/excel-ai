import type {
  CategoricalProfile,
  Cell,
  ColumnProfile,
  DateProfile,
  NumberFormat,
  NumericProfile,
  SheetProfile,
  TextProfile,
  TypedRow,
} from "../types";
import type { ParsedSheet } from "./parse";
import { findQualityIssues } from "./quality";

/** A column is numeric/date when at least this share of its non-empty cells parse as such. */
const TYPE_THRESHOLD = 0.95;
/** Text columns with few distinct values are categories; the rest are free text or IDs. */
const MAX_CATEGORIES = 25;
const TOP_VALUES = 10;

const PLAIN_NUMBER = /^[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?$/;
const DATE_STRING = /^\d{4}-\d{2}(-\d{2})?([T ]\d{2}:\d{2}(:\d{2})?)?/;
const CURRENCY = /[$€£¥]/;
const PERCENT_NAME = /margin|rate|percent|pct|%|share/i;

export function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "");
}

export interface ParsedNumber {
  value: number;
  format: NumberFormat;
  fromText: boolean;
}

/**
 * Parses numbers stored as numbers or as text: "0.217", "1,200", "12%", "€1,200", "(350)".
 * Percentages become fractions ("12%" → 0.12).
 */
export function parseNumber(v: unknown): ParsedNumber | null {
  if (typeof v === "number") return Number.isFinite(v) ? { value: v, format: "number", fromText: false } : null;
  if (typeof v !== "string") return null;
  let s = v.trim();
  if (!s) return null;

  let sign = 1;
  if (/^\(.*\)$/.test(s)) {
    sign = -1;
    s = s.slice(1, -1).trim();
  }
  let format: NumberFormat = "number";
  if (s.endsWith("%")) {
    format = "percent";
    s = s.slice(0, -1).trim();
  } else if (CURRENCY.test(s)) {
    format = "currency";
    s = s.replace(CURRENCY, "").trim();
  }
  if (s.startsWith("-")) {
    sign *= -1;
    s = s.slice(1).trim();
  } else if (s.startsWith("+")) {
    s = s.slice(1).trim();
  }
  if (!s || /^[-+]/.test(s) || !PLAIN_NUMBER.test(s)) return null;
  const n = Number(s.replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  // "55.9%" / 100 is 0.5589999999999999 in floating point; round the noise away so it stays 0.559.
  const value = format === "percent" ? Number((n / 100).toPrecision(15)) : n;
  return { value: sign * value, format, fromText: true };
}

export function toNumber(v: unknown): number | null {
  return parseNumber(v)?.value ?? null;
}

/**
 * The calendar date of a date cell. SheetJS returns Excel dates as *local* midnight, so reading them
 * in UTC would shift every date back a day east of Greenwich. Use the local calendar fields instead.
 */
export function calendarDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${String(y).padStart(4, "0")}-${m}-${day}`;
}

/** Parses real date cells and ISO-like strings ("2026-01", "2026-01-31"). Returns an ISO date string. */
export function toDate(v: unknown): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : calendarDate(v);
  if (typeof v === "string" && DATE_STRING.test(v.trim())) {
    const s = v.trim();
    const d = new Date(s.length === 7 ? `${s}-01` : s);
    return Number.isNaN(d.getTime()) ? null : s.slice(0, 10);
  }
  return null;
}

/** Quantile with linear interpolation (Excel QUARTILE.INC / numpy default). `sorted` must be ascending. */
export function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function numericProfile(name: string, parsed: ParsedNumber[], missing: number): NumericProfile {
  const values = parsed.map((p) => p.value);
  const sorted = [...values].sort((a, b) => a - b);
  const n = values.length;
  const sum = values.reduce((a, b) => a + b, 0);
  const mean = sum / n;
  // Sample variance (n - 1), matching Excel VAR.S / STDEV.S.
  const variance = n > 1 ? values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1) : 0;
  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);
  const iqr = q3 - q1;

  let format: NumberFormat = "number";
  const textFormats = parsed.filter((p) => p.format !== "number");
  if (textFormats.length > n / 2) format = textFormats[0].format;
  else if (PERCENT_NAME.test(name) && sorted[0] >= -1.5 && sorted[n - 1] <= 1.5) format = "percent";

  return {
    name,
    kind: "numeric",
    format,
    count: n,
    missing,
    sum,
    mean,
    median: quantile(sorted, 0.5),
    min: sorted[0],
    max: sorted[n - 1],
    range: sorted[n - 1] - sorted[0],
    variance,
    stdDev: Math.sqrt(variance),
    q1,
    q3,
    iqr,
    outliers: values.filter((v) => v < q1 - 1.5 * iqr || v > q3 + 1.5 * iqr).length,
    coercedFromText: parsed.some((p) => p.fromText),
  };
}

function countValues(values: string[]): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

function cellToString(v: unknown): string {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : calendarDate(v);
  return String(v).trim();
}

export function profileColumn(name: string, raw: unknown[]): ColumnProfile {
  const present = raw.filter((v) => !isEmpty(v));
  const missing = raw.length - present.length;

  if (present.length > 0) {
    const numbers = present.map(parseNumber).filter((n): n is ParsedNumber => n !== null);
    if (numbers.length / present.length >= TYPE_THRESHOLD) {
      return numericProfile(name, numbers, missing);
    }

    const dates = present.map(toDate).filter((d): d is string => d !== null);
    if (dates.length / present.length >= TYPE_THRESHOLD) {
      const sorted = [...dates].sort();
      const profile: DateProfile = {
        name,
        kind: "date",
        count: dates.length,
        missing,
        min: sorted[0],
        max: sorted[sorted.length - 1],
        uniqueCount: new Set(dates).size,
      };
      return profile;
    }
  }

  const strings = present.map(cellToString);
  const counted = countValues(strings);
  if (counted.length > 0 && counted.length <= MAX_CATEGORIES) {
    const profile: CategoricalProfile = {
      name,
      kind: "categorical",
      count: strings.length,
      missing,
      uniqueCount: counted.length,
      topValues: counted.slice(0, TOP_VALUES),
    };
    return profile;
  }

  const profile: TextProfile = {
    name,
    kind: "text",
    count: strings.length,
    missing,
    uniqueCount: counted.length,
    sampleValues: strings.slice(0, 5),
  };
  return profile;
}

/** Converts a raw cell to the column's type: number, ISO date string, or trimmed string. */
export function typeCell(v: unknown, profile: ColumnProfile): Cell {
  if (isEmpty(v)) return null;
  switch (profile.kind) {
    case "numeric":
      return toNumber(v);
    case "date":
      return toDate(v);
    default:
      return cellToString(v);
  }
}

export interface ProfiledSheet {
  profile: SheetProfile;
  /** Typed rows the agent tools run on. Never sent to the model whole. */
  table: TypedRow[];
  rowNumbers: number[];
}

export function profileSheet(sheet: ParsedSheet): ProfiledSheet {
  const summary: Record<string, ColumnProfile> = {};

  for (const col of sheet.headers) {
    summary[col] = profileColumn(
      col,
      sheet.rows.map((r) => r[col])
    );
  }

  const table: TypedRow[] = sheet.rows.map((raw) => {
    const row: TypedRow = {};
    for (const col of sheet.headers) row[col] = typeCell(raw[col], summary[col]);
    return row;
  });

  const { issues, derived } = findQualityIssues(sheet.headers, summary, table, sheet.rowNumbers);

  return {
    profile: {
      sheetName: sheet.name,
      headerRow: sheet.headerRow,
      rows: table.length,
      columns: sheet.headers,
      summary,
      quality: [...sheet.notes, ...issues],
      derived,
    },
    table,
    rowNumbers: sheet.rowNumbers,
  };
}
