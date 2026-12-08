import { z } from "zod";
import { tool } from "@langchain/core/tools";
import type { Cell, ChartSpec, ColumnKind, NumberFormat, SheetProfile, TypedRow } from "../types";
import { quantile } from "../analysis/profile";

/**
 * Deterministic, read-only tools the analyst agent calls (spec 02). Schemas avoid unions and
 * nullable types: Gemini's function-calling schema rejects some of them.
 */

export const MAX_ROWS = 50;
export const MAX_CHARTS = 4;

export class ToolError extends Error {}

export interface ToolContext {
  table: TypedRow[];
  rowNumbers: number[];
  profile: SheetProfile;
}

/** A tabular tool result: what charts can be drawn from. */
export interface ResultTable {
  columns: string[];
  rows: TypedRow[];
  formats: Record<string, NumberFormat>;
}

export interface ToolResult {
  id: string;
  tool: string;
  label: string;
  ok: boolean;
  summary: string;
  /** What the model sees (besides id and label). */
  data: unknown;
  table?: ResultTable;
  chart?: ChartSpec;
}

// ---------- schemas ----------

const filterSchema = z.object({
  column: z.string(),
  op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "in", "contains"]),
  value: z.string().describe("Compared as a number for numeric columns. For 'in', separate values with |."),
});

const metricSchema = z.object({
  column: z.string().describe("Numeric column to aggregate. Use any column for count."),
  fn: z.enum(["sum", "mean", "median", "min", "max", "count", "ratio"]),
  denominator: z
    .string()
    .optional()
    .describe("Only for ratio: ratio = sum(column) / sum(denominator), e.g. Net Profit / Revenue for margin."),
});

export const schemas = {
  aggregate: z.object({
    groupBy: z.array(z.string()).max(2).describe("0–2 categorical or date columns. Empty for overall totals."),
    metrics: z.array(metricSchema).min(1).max(4),
    filters: z.array(filterSchema).optional(),
    sortBy: z.string().optional().describe("A metric label or groupBy column to sort by."),
    descending: z.boolean().optional(),
    limit: z.number().int().min(1).max(MAX_ROWS).optional(),
  }),
  time_series: z.object({
    dateColumn: z.string(),
    metric: metricSchema,
    granularity: z.enum(["day", "month", "quarter", "year"]),
    splitBy: z.string().optional().describe("A categorical column: one series per value."),
    filters: z.array(filterSchema).optional(),
  }),
  correlate: z.object({
    columns: z.array(z.string()).min(2).max(8).describe("Numeric columns."),
  }),
  find_outliers: z.object({
    column: z.string(),
    method: z.enum(["iqr", "zscore"]),
    groupBy: z.string().optional().describe("Find outliers within each group of this categorical column."),
  }),
  get_rows: z.object({
    filters: z.array(filterSchema).optional(),
    columns: z.array(z.string()).optional(),
    sortBy: z.string().optional(),
    descending: z.boolean().optional(),
    limit: z.number().int().min(1).max(MAX_ROWS).optional(),
  }),
  propose_chart: z.object({
    type: z.enum(["line", "bar", "stacked-bar", "scatter"]),
    title: z.string().describe("The question the chart answers, e.g. 'Which product drives profit?'"),
    source: z.string().describe("Id of an earlier aggregate, time_series or get_rows result, e.g. t2."),
    x: z.string().describe("Column of the source result for the x axis (or categories)."),
    y: z.array(z.string()).min(1).max(4).describe("Value column(s) of the source result."),
    series: z
      .string()
      .optional()
      .describe("A column of the source result to split into one line or bar per value; y must then have one column."),
  }),
} as const;

export type ToolName = keyof typeof schemas;

/** Shown in the UI while a tool runs. */
export const toolVerbs: Record<ToolName, string> = {
  aggregate: "Aggregating",
  time_series: "Building a time series",
  correlate: "Checking correlations",
  find_outliers: "Looking for outliers",
  get_rows: "Reading rows",
  propose_chart: "Drawing a chart",
};

const descriptions: Record<ToolName, string> = {
  aggregate: "Group rows and compute sums, means, medians, min/max, counts or ratios of sums. Use for totals, rankings and comparisons.",
  time_series: "A metric per period (day/month/quarter/year), optionally one series per category, with period-over-period change in % (and in percentage points for ratios).",
  correlate: "Pearson correlation between numeric columns.",
  find_outliers: "Rows whose value is unusual (IQR or z-score), optionally within groups.",
  get_rows: `Fetch up to ${MAX_ROWS} individual rows, filtered and sorted. Prefer aggregate when you need totals.`,
  propose_chart: `Add a chart to the answer from an earlier tool result. At most ${MAX_CHARTS}. Each must answer a question you raise.`,
};

/** Tool definitions for model.bindTools(). Execution happens in Toolbox.run, not here. */
export const toolDefinitions = (Object.keys(schemas) as ToolName[]).map((name) =>
  tool(async () => "", { name, description: descriptions[name], schema: schemas[name] })
);

// ---------- helpers ----------

const round = (x: number, d = 4) => {
  const f = 10 ** d;
  return Math.round(x * f) / f;
};

type Filter = z.infer<typeof filterSchema>;
type Metric = z.infer<typeof metricSchema>;

function kindOf(ctx: ToolContext, column: string): ColumnKind {
  const p = ctx.profile.summary[column];
  if (!p) {
    throw new ToolError(`Unknown column "${column}". Columns are: ${ctx.profile.columns.join(", ")}.`);
  }
  return p.kind;
}

function requireKind(ctx: ToolContext, column: string, kinds: ColumnKind[], role: string) {
  const kind = kindOf(ctx, column);
  if (!kinds.includes(kind)) {
    throw new ToolError(`"${column}" is ${kind}; ${role} must be ${kinds.join(" or ")}.`);
  }
}

function formatOf(ctx: ToolContext, column: string): NumberFormat {
  const p = ctx.profile.summary[column];
  return p?.kind === "numeric" ? p.format : "number";
}

function matches(cell: Cell, f: Filter, numeric: boolean): boolean {
  if (f.op === "in") {
    const options = f.value.split("|").map((s) => s.trim().toLowerCase());
    return cell !== null && options.includes(String(cell).toLowerCase());
  }
  if (f.op === "contains") return cell !== null && String(cell).toLowerCase().includes(f.value.toLowerCase());
  if (cell === null) return f.op === "neq";
  if (numeric) {
    const v = Number(f.value);
    if (!Number.isFinite(v)) throw new ToolError(`Filter value "${f.value}" for ${f.column} must be a number.`);
    const c = cell as number;
    switch (f.op) {
      case "eq": return c === v;
      case "neq": return c !== v;
      case "gt": return c > v;
      case "gte": return c >= v;
      case "lt": return c < v;
      case "lte": return c <= v;
    }
  }
  const a = String(cell).toLowerCase();
  const b = f.value.trim().toLowerCase();
  switch (f.op) {
    case "eq": return a === b;
    case "neq": return a !== b;
    case "gt": return a > b;
    case "gte": return a >= b;
    case "lt": return a < b;
    case "lte": return a <= b;
  }
  return false;
}

function filterRows(ctx: ToolContext, filters: Filter[] = []): number[] {
  const numeric = filters.map((f) => kindOf(ctx, f.column) === "numeric");
  const idx: number[] = [];
  ctx.table.forEach((row, i) => {
    if (filters.every((f, k) => matches(row[f.column], f, numeric[k]))) idx.push(i);
  });
  return idx;
}

export function metricKey(m: Metric): string {
  switch (m.fn) {
    case "sum": return m.column;
    case "mean": return `Average ${m.column}`;
    case "median": return `Median ${m.column}`;
    case "min": return `Min ${m.column}`;
    case "max": return `Max ${m.column}`;
    case "count": return "Rows";
    case "ratio": return `${m.column} ÷ ${m.denominator}`;
  }
}

function metricFormat(ctx: ToolContext, m: Metric): NumberFormat {
  if (m.fn === "count") return "number";
  if (m.fn === "ratio") return "percent";
  return formatOf(ctx, m.column);
}

function validateMetric(ctx: ToolContext, m: Metric) {
  if (m.fn === "count") return;
  requireKind(ctx, m.column, ["numeric"], `${m.fn} column`);
  if (m.fn === "ratio") {
    if (!m.denominator) throw new ToolError("ratio needs a denominator column.");
    requireKind(ctx, m.denominator, ["numeric"], "the denominator");
  }
}

function computeMetric(ctx: ToolContext, m: Metric, idx: number[]): number | null {
  if (m.fn === "count") return idx.length;
  const vals = idx.map((i) => ctx.table[i][m.column]).filter((v): v is number => typeof v === "number");
  if (m.fn === "ratio") {
    const den = idx.map((i) => ctx.table[i][m.denominator!]).filter((v): v is number => typeof v === "number");
    const d = den.reduce((a, b) => a + b, 0);
    return d === 0 ? null : round(vals.reduce((a, b) => a + b, 0) / d);
  }
  if (vals.length === 0) return null;
  const sorted = [...vals].sort((a, b) => a - b);
  switch (m.fn) {
    case "sum": return round(vals.reduce((a, b) => a + b, 0));
    case "mean": return round(vals.reduce((a, b) => a + b, 0) / vals.length);
    case "median": return round(quantile(sorted, 0.5));
    case "min": return sorted[0];
    case "max": return sorted[sorted.length - 1];
  }
}

function groupIndices(ctx: ToolContext, idx: number[], keyOf: (row: TypedRow) => string[]): Map<string, { key: string[]; idx: number[] }> {
  const groups = new Map<string, { key: string[]; idx: number[] }>();
  for (const i of idx) {
    const key = keyOf(ctx.table[i]);
    const k = JSON.stringify(key);
    if (!groups.has(k)) groups.set(k, { key, idx: [] });
    groups.get(k)!.idx.push(i);
  }
  return groups;
}

function sortRows(rows: TypedRow[], by: string | undefined, descending = false) {
  if (!by) return;
  rows.sort((a, b) => {
    const x = a[by];
    const y = b[by];
    if (x === y) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
    return descending ? -c : c;
  });
}

function filterLabel(filters: Filter[] = []): string {
  if (filters.length === 0) return "";
  const ops: Record<Filter["op"], string> = { eq: "=", neq: "≠", gt: ">", gte: "≥", lt: "<", lte: "≤", in: "in", contains: "contains" };
  return ` where ${filters.map((f) => `${f.column} ${ops[f.op]} ${f.value}`).join(", ")}`;
}

function bucket(iso: string, granularity: "day" | "month" | "quarter" | "year"): string {
  switch (granularity) {
    case "day": return iso.slice(0, 10);
    case "month": return iso.slice(0, 7);
    case "year": return iso.slice(0, 4);
    case "quarter": return `${iso.slice(0, 4)}-Q${Math.floor((Number(iso.slice(5, 7)) - 1) / 3) + 1}`;
  }
}

// ---------- tools ----------

type Output = Omit<ToolResult, "id" | "tool" | "ok">;

function aggregate(ctx: ToolContext, a: z.infer<typeof schemas.aggregate>): Output {
  a.groupBy.forEach((g) => requireKind(ctx, g, ["categorical", "date", "text"], "groupBy"));
  a.metrics.forEach((m) => validateMetric(ctx, m));
  const keys = a.metrics.map(metricKey);
  const idx = filterRows(ctx, a.filters);
  const groups = groupIndices(ctx, idx, (row) => a.groupBy.map((g) => (row[g] === null ? "(blank)" : String(row[g]))));

  const rows: TypedRow[] = [...groups.values()].map(({ key, idx: gi }) => {
    const row: TypedRow = {};
    a.groupBy.forEach((g, k) => (row[g] = key[k]));
    a.metrics.forEach((m, k) => (row[keys[k]] = computeMetric(ctx, m, gi)));
    return row;
  });
  if (a.sortBy && ![...a.groupBy, ...keys].includes(a.sortBy)) {
    throw new ToolError(`sortBy must be one of: ${[...a.groupBy, ...keys].join(", ")}.`);
  }
  sortRows(rows, a.sortBy, a.descending);
  const limit = Math.min(a.limit ?? MAX_ROWS, MAX_ROWS);
  const shown = rows.slice(0, limit);

  const formats: Record<string, NumberFormat> = {};
  a.metrics.forEach((m, k) => (formats[keys[k]] = metricFormat(ctx, m)));
  const columns = [...a.groupBy, ...keys];
  const label = `${keys.join(", ")}${a.groupBy.length ? ` by ${a.groupBy.join(" × ")}` : " (overall)"}${filterLabel(a.filters)}`;
  return {
    label,
    summary: a.groupBy.length ? `${rows.length} group${rows.length === 1 ? "" : "s"}` : "1 total",
    data: { columns, rows: shown, matchedRows: idx.length, groups: rows.length, truncated: rows.length > shown.length, formats },
    table: { columns, rows: shown, formats },
  };
}

function timeSeries(ctx: ToolContext, a: z.infer<typeof schemas.time_series>): Output {
  requireKind(ctx, a.dateColumn, ["date"], "dateColumn");
  validateMetric(ctx, a.metric);
  if (a.splitBy) requireKind(ctx, a.splitBy, ["categorical", "text"], "splitBy");
  const key = metricKey(a.metric);
  const isRatio = a.metric.fn === "ratio";
  const idx = filterRows(ctx, a.filters).filter((i) => ctx.table[i][a.dateColumn] !== null);
  const groups = groupIndices(ctx, idx, (row) => [
    bucket(String(row[a.dateColumn]), a.granularity),
    a.splitBy ? (row[a.splitBy] === null ? "(blank)" : String(row[a.splitBy])) : "",
  ]);

  const all = [...groups.values()]
    .map(({ key: [period, series], idx: gi }) => ({ period, series, value: computeMetric(ctx, a.metric, gi) }))
    .sort((x, y) => x.period.localeCompare(y.period) || x.series.localeCompare(y.series));

  const bySeries = new Map<string, { period: string; value: number | null }[]>();
  for (const p of all) {
    if (!bySeries.has(p.series)) bySeries.set(p.series, []);
    bySeries.get(p.series)!.push(p);
  }

  const pct = (from: number | null, to: number | null) =>
    from === null || to === null || from === 0 ? null : round(((to - from) / Math.abs(from)) * 100, 1);
  const pts = (from: number | null, to: number | null) => (from === null || to === null ? null : round((to - from) * 100, 1));

  const rows: TypedRow[] = [];
  const series: Record<string, Cell>[] = [];
  for (const [name, points] of bySeries) {
    points.forEach((p, i) => {
      const prev = i > 0 ? points[i - 1].value : null;
      const row: TypedRow = { period: p.period };
      if (a.splitBy) row[a.splitBy] = name;
      row[key] = p.value;
      row["Change %"] = i > 0 ? pct(prev, p.value) : null;
      if (isRatio) row["Change (pts)"] = i > 0 ? pts(prev, p.value) : null;
      rows.push(row);
    });
    const first = points[0];
    const last = points[points.length - 1];
    const s: Record<string, Cell> = {
      first: first.period,
      last: last.period,
      firstValue: first.value,
      lastValue: last.value,
      changePct: pct(first.value, last.value),
    };
    if (a.splitBy) s[a.splitBy] = name;
    if (isRatio) s.changePts = pts(first.value, last.value);
    series.push(s);
  }
  rows.sort((x, y) => String(x.period).localeCompare(String(y.period)));
  const shown = rows.slice(0, MAX_ROWS);
  const columns = ["period", ...(a.splitBy ? [a.splitBy] : []), key, "Change %", ...(isRatio ? ["Change (pts)"] : [])];
  const formats: Record<string, NumberFormat> = { [key]: metricFormat(ctx, a.metric) };
  const periods = new Set(all.map((p) => p.period)).size;

  return {
    label: `${key} by ${a.granularity}${a.splitBy ? ` × ${a.splitBy}` : ""}${filterLabel(a.filters)}`,
    summary: `${periods} period${periods === 1 ? "" : "s"}${a.splitBy ? ` × ${bySeries.size} series` : ""}`,
    data: {
      columns,
      rows: shown,
      series,
      truncated: rows.length > shown.length,
      note: rows.length > shown.length ? "Truncated: use a coarser granularity or a filter." : undefined,
      formats,
    },
    table: { columns, rows: shown, formats },
  };
}

function pearson(xs: number[], ys: number[]): number {
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let c = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    c += (xs[i] - mx) * (ys[i] - my);
    vx += (xs[i] - mx) ** 2;
    vy += (ys[i] - my) ** 2;
  }
  return vx === 0 || vy === 0 ? 0 : c / Math.sqrt(vx * vy);
}

function correlate(ctx: ToolContext, a: z.infer<typeof schemas.correlate>): Output {
  a.columns.forEach((c) => requireKind(ctx, c, ["numeric"], "correlate columns"));
  const pairs: { a: string; b: string; r: number; n: number }[] = [];
  for (let i = 0; i < a.columns.length; i++) {
    for (let j = i + 1; j < a.columns.length; j++) {
      const xs: number[] = [];
      const ys: number[] = [];
      for (const row of ctx.table) {
        const x = row[a.columns[i]];
        const y = row[a.columns[j]];
        if (typeof x === "number" && typeof y === "number") {
          xs.push(x);
          ys.push(y);
        }
      }
      if (xs.length >= 3) pairs.push({ a: a.columns[i], b: a.columns[j], r: round(pearson(xs, ys), 3), n: xs.length });
    }
  }
  pairs.sort((p, q) => Math.abs(q.r) - Math.abs(p.r));
  return {
    label: `Correlation: ${a.columns.join(", ")}`,
    summary: `${pairs.length} pair${pairs.length === 1 ? "" : "s"}`,
    data: { pairs, note: "Correlation is not causation; n is the number of rows with both values." },
  };
}

function findOutliers(ctx: ToolContext, a: z.infer<typeof schemas.find_outliers>): Output {
  requireKind(ctx, a.column, ["numeric"], "column");
  if (a.groupBy) requireKind(ctx, a.groupBy, ["categorical", "date", "text"], "groupBy");
  const all = ctx.table.map((_, i) => i).filter((i) => typeof ctx.table[i][a.column] === "number");
  const groups = a.groupBy
    ? groupIndices(ctx, all, (row) => [String(row[a.groupBy!] ?? "(blank)")])
    : new Map([["all", { key: ["all"], idx: all }]]);
  const labelCols = ctx.profile.columns.filter((c) => ctx.profile.summary[c].kind === "categorical" || ctx.profile.summary[c].kind === "date").slice(0, 3);

  const found: TypedRow[] = [];
  for (const { idx } of groups.values()) {
    const vals = idx.map((i) => ctx.table[i][a.column] as number);
    if (vals.length < 4) continue;
    let low: number;
    let high: number;
    if (a.method === "iqr") {
      const sorted = [...vals].sort((x, y) => x - y);
      const q1 = quantile(sorted, 0.25);
      const q3 = quantile(sorted, 0.75);
      low = q1 - 1.5 * (q3 - q1);
      high = q3 + 1.5 * (q3 - q1);
    } else {
      const mean = vals.reduce((x, y) => x + y, 0) / vals.length;
      const sd = Math.sqrt(vals.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (vals.length - 1));
      low = mean - 3 * sd;
      high = mean + 3 * sd;
    }
    for (const i of idx) {
      const v = ctx.table[i][a.column] as number;
      if (v < low || v > high) {
        const row: TypedRow = { Row: ctx.rowNumbers[i] };
        for (const c of labelCols) row[c] = ctx.table[i][c];
        row[a.column] = v;
        row.expectedLow = round(low);
        row.expectedHigh = round(high);
        found.push(row);
      }
    }
  }
  const shown = found.slice(0, MAX_ROWS);
  return {
    label: `Outliers in ${a.column}${a.groupBy ? ` within ${a.groupBy}` : ""}`,
    summary: `${found.length} outlier${found.length === 1 ? "" : "s"}`,
    data: { method: a.method, rows: shown, count: found.length, truncated: found.length > shown.length },
  };
}

function getRows(ctx: ToolContext, a: z.infer<typeof schemas.get_rows>): Output {
  const cols = a.columns?.length ? a.columns : ctx.profile.columns;
  cols.forEach((c) => kindOf(ctx, c));
  if (a.sortBy) kindOf(ctx, a.sortBy);
  const idx = filterRows(ctx, a.filters);
  const rows: TypedRow[] = idx.map((i) => {
    const row: TypedRow = { Row: ctx.rowNumbers[i] };
    for (const c of cols) row[c] = ctx.table[i][c];
    if (a.sortBy && !(a.sortBy in row)) row[a.sortBy] = ctx.table[i][a.sortBy];
    return row;
  });
  sortRows(rows, a.sortBy, a.descending);
  const shown = rows.slice(0, Math.min(a.limit ?? 20, MAX_ROWS));
  const columns = ["Row", ...cols];
  const formats: Record<string, NumberFormat> = {};
  for (const c of cols) formats[c] = formatOf(ctx, c);
  return {
    label: `Rows${filterLabel(a.filters)}`,
    summary: `${shown.length} of ${rows.length} rows`,
    data: { columns, rows: shown, matched: rows.length },
    table: { columns, rows: shown, formats },
  };
}

function proposeChart(
  a: z.infer<typeof schemas.propose_chart>,
  results: Map<string, ToolResult>,
  chartCount: number,
  id: string
): Output {
  if (chartCount >= MAX_CHARTS) throw new ToolError(`Chart limit reached (${MAX_CHARTS}).`);
  const source = results.get(a.source);
  if (!source || !source.ok) throw new ToolError(`No successful result with id "${a.source}".`);
  if (!source.table) throw new ToolError(`Result ${a.source} (${source.tool}) is not a table; chart an aggregate, time_series or get_rows result.`);
  const { columns, rows, formats } = source.table;
  const need = [a.x, ...a.y, ...(a.series ? [a.series] : [])];
  const missing = need.filter((c) => !columns.includes(c));
  if (missing.length) throw new ToolError(`Result ${a.source} has no column ${missing.join(", ")}. Its columns are: ${columns.join(", ")}.`);

  let data: TypedRow[] = rows.map((r) => Object.fromEntries([a.x, ...a.y].map((c) => [c, r[c]])));
  let y = a.y;
  // series equal to x (bars of Revenue by Product, "split by Product") would give each bar its own
  // series with one value: thin bars in empty slots. It adds nothing, so ignore it.
  if (a.series && a.series !== a.x) {
    if (a.y.length !== 1) throw new ToolError("With series, y must have exactly one column.");
    // Pivot long → wide: one row per x, one column per series value.
    const wide = new Map<string, TypedRow>();
    const seriesNames: string[] = [];
    for (const r of rows) {
      const x = String(r[a.x]);
      const s = String(r[a.series]);
      if (!seriesNames.includes(s)) seriesNames.push(s);
      if (!wide.has(x)) wide.set(x, { [a.x]: r[a.x] });
      wide.get(x)![s] = r[a.y[0]];
    }
    data = [...wide.values()];
    y = seriesNames.slice(0, 8);
  }

  const chart: ChartSpec = {
    id,
    type: a.type,
    title: a.title,
    source: source.id,
    sourceLabel: source.label,
    x: a.x,
    y,
    format: formats[a.y[0]] ?? "number",
    data,
  };
  return { label: `Chart: ${a.title}`, summary: "Chart added", data: { chartId: id, series: y }, chart };
}

// ---------- toolbox ----------

export class Toolbox {
  readonly results = new Map<string, ToolResult>();
  readonly charts: ChartSpec[] = [];
  private counter = 0;

  constructor(
    private readonly ctx: ToolContext,
    private readonly idPrefix = "t"
  ) {}

  get callCount(): number {
    return this.counter;
  }

  /** The id the next run() will assign. */
  nextId(): string {
    return `${this.idPrefix}${this.counter + 1}`;
  }

  /** Validates and runs one tool call. Never throws: errors come back as a failed result the model can read. */
  run(name: string, args: unknown): ToolResult {
    this.counter += 1;
    const id = `${this.idPrefix}${this.counter}`;
    const result = this.execute(id, name, args);
    this.results.set(id, result);
    if (result.chart) this.charts.push(result.chart);
    return result;
  }

  private execute(id: string, name: string, args: unknown): ToolResult {
    const fail = (message: string, label = name): ToolResult => ({
      id,
      tool: name,
      label,
      ok: false,
      summary: message,
      data: { error: message },
    });

    if (!(name in schemas)) return fail(`Unknown tool "${name}".`);
    const parsed = schemas[name as ToolName].safeParse(args);
    if (!parsed.success) {
      return fail(`Invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
    }
    try {
      const out = this.dispatch(name as ToolName, parsed.data, id);
      return { id, tool: name, ok: true, ...out };
    } catch (err) {
      if (err instanceof ToolError) return fail(err.message);
      throw err;
    }
  }

  private dispatch(name: ToolName, args: unknown, id: string): Output {
    switch (name) {
      case "aggregate": return aggregate(this.ctx, args as z.infer<typeof schemas.aggregate>);
      case "time_series": return timeSeries(this.ctx, args as z.infer<typeof schemas.time_series>);
      case "correlate": return correlate(this.ctx, args as z.infer<typeof schemas.correlate>);
      case "find_outliers": return findOutliers(this.ctx, args as z.infer<typeof schemas.find_outliers>);
      case "get_rows": return getRows(this.ctx, args as z.infer<typeof schemas.get_rows>);
      case "propose_chart":
        return proposeChart(args as z.infer<typeof schemas.propose_chart>, this.results, this.charts.length, `chart-${id}`);
    }
  }

  /** The JSON the model receives for a result. */
  static toModelContent(r: ToolResult): string {
    return JSON.stringify({ id: r.id, label: r.label, ...(r.data as object) });
  }
}
