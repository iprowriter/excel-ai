// Mirrors backend/src/types.ts: change both together (AGENTS.md rule 4).

export type ExcelRow = Record<string, unknown>;

/** A cell after typing: numbers for numeric columns, ISO strings for dates, trimmed strings otherwise. */
export type Cell = string | number | null;
export type TypedRow = Record<string, Cell>;

export type ColumnKind = "numeric" | "date" | "categorical" | "text";
export type NumberFormat = "number" | "percent" | "currency";

interface BaseProfile {
  name: string;
  kind: ColumnKind;
  /** Non-empty cells. */
  count: number;
  /** Empty or blank cells. */
  missing: number;
}

export interface NumericProfile extends BaseProfile {
  kind: "numeric";
  format: NumberFormat;
  sum: number;
  mean: number;
  median: number;
  min: number;
  max: number;
  range: number;
  /** Sample variance (n - 1). */
  variance: number;
  stdDev: number;
  q1: number;
  q3: number;
  iqr: number;
  /** Values outside 1.5 × IQR from the quartiles. */
  outliers: number;
  /** True when some values were numbers stored as text, e.g. "0.217" or "12%". */
  coercedFromText: boolean;
}

export interface DateProfile extends BaseProfile {
  kind: "date";
  min: string;
  max: string;
  uniqueCount: number;
}

export interface CategoricalProfile extends BaseProfile {
  kind: "categorical";
  uniqueCount: number;
  topValues: { value: string; count: number }[];
}

export interface TextProfile extends BaseProfile {
  kind: "text";
  uniqueCount: number;
  sampleValues: string[];
}

export type ColumnProfile = NumericProfile | DateProfile | CategoricalProfile | TextProfile;

export type IssueKind =
  | "text-numbers"
  | "derived-mismatch"
  | "dependency"
  | "missing"
  | "constant"
  | "totals-row"
  | "merged-cells"
  | "title-rows";

export interface Issue {
  kind: IssueKind;
  severity: "info" | "watch";
  columns: string[];
  message: string;
  /** Spreadsheet row numbers (1-based, as Excel shows them). */
  rows?: number[];
}

export interface DerivedColumn {
  column: string;
  formula: string;
  inputs: string[];
  /** False when the column only matches the formula after rounding or truncation. */
  exact: boolean;
}

export interface SheetSummary {
  name: string;
  rows: number;
  columns: number;
}

export interface SheetProfile {
  sheetName: string;
  /** Spreadsheet row number of the header row. */
  headerRow: number;
  rows: number;
  columns: string[];
  summary: Record<string, ColumnProfile>;
  quality: Issue[];
  derived: DerivedColumn[];
}

export type ChartType = "line" | "bar" | "stacked-bar" | "scatter";

export interface ChartSpec {
  id: string;
  type: ChartType;
  /** The question the chart answers. */
  title: string;
  /** Tool result id the data comes from. */
  source: string;
  sourceLabel: string;
  x: string;
  y: string[];
  format: NumberFormat;
  data: TypedRow[];
}

export interface Source {
  id: string;
  label: string;
}

export interface Kpi {
  label: string;
  value: number;
  format: NumberFormat;
  change?: { value: number; unit: "%" | "pts" | ""; period: string };
  evidence: string[];
}

export interface Insight {
  title: string;
  body: string;
  kind: "trend" | "comparison" | "anomaly" | "quality";
  severity: "info" | "watch" | "risk";
  evidence: string[];
}

export interface Recommendation {
  text: string;
  evidence: string[];
}

export interface Report {
  headline: string;
  summary: string;
  kpis: Kpi[];
  insights: Insight[];
  recommendations: Recommendation[];
  charts: ChartSpec[];
  sources: Source[];
  /** True when the model failed and the report was built from the profile alone. */
  fallback: boolean;
  /** Set when this report is a replay of a run recorded in the repo (backend/demo, ADR 0007). */
  recorded?: RecordingInfo;
}

export interface RecordingInfo {
  model: string;
  /** ISO timestamp of the recording. */
  recordedAt: string;
}

export interface Step {
  id: string;
  tool: string;
  label: string;
  state: "start" | "end";
  summary?: string;
  ms?: number;
  error?: boolean;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  charts?: ChartSpec[];
  sources?: Source[];
  /** A replayed recorded answer (ADR 0007), not a live model call. */
  recorded?: boolean;
}

export interface SessionSnapshot {
  sessionId: string;
  fileName: string;
  sheets: SheetSummary[];
  activeSheet: string;
  profile: SheetProfile;
  report: Report | null;
  messages: ChatMessage[];
  /** The latest suggested questions: starters after the report, follow-ups after each answer. */
  suggestions: string[];
}

/** Server-Sent Events, see docs/specs/03-api.md. */
export type StreamEvent =
  | { event: "session"; data: { sessionId: string; fileName: string; sheets: SheetSummary[]; activeSheet: string } }
  | { event: "profile"; data: SheetProfile }
  | { event: "step"; data: Step }
  | { event: "chart"; data: ChartSpec }
  | { event: "token"; data: { text: string } }
  | { event: "report"; data: Report }
  | { event: "suggestions"; data: string[] }
  | { event: "error"; data: { error: string; recoverable: boolean } }
  | { event: "done"; data: { ms: number; toolCalls: number; recorded?: boolean } };
